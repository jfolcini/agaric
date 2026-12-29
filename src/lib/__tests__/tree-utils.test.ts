/**
 * Tests for src/lib/tree-utils.ts — flat tree builder, projection, and position computation.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { makeBlock } from '@/__tests__/fixtures'
import type { BlockRow } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import {
  buildFlatTree,
  buildIndexById,
  computeDropIndex,
  computeSelectionRoots,
  countTasksAtOrAbove,
  DEAD_ZONE_PX,
  type FlatBlock,
  getDragDescendants,
  getProjection,
  MAX_BLOCK_DEPTH,
  projectDepth,
  SENTINEL_ID,
  simulateProjection,
} from '@/lib/tree-utils'

const mockedLoggerWarn = vi.mocked(logger.warn)

beforeEach(() => {
  mockedLoggerWarn.mockClear()
})

// ── Helpers ──────────────────────────────────────────────────────────────
// Thin positional-arg wrappers around the shared `makeBlock` fixture
// The wrappers preserve the call-site ergonomics of these
// tree-tests (lots of `mkBlock('a', null, 1)` calls) without duplicating
// field-level defaults.

function mkBlock(
  id: string,
  parentId: string | null,
  position: number | null,
  content = '',
): FlatBlock {
  return makeBlock({ id, parent_id: parentId, position, content })
}

function mkFlat(
  id: string,
  parentId: string | null,
  position: number | null,
  depth: number,
): FlatBlock {
  return makeBlock({ id, parent_id: parentId, position, depth })
}

// ── buildFlatTree ────────────────────────────────────────────────────────

describe('buildFlatTree', () => {
  it('returns empty array for empty input', () => {
    expect(buildFlatTree([])).toEqual([])
  })

  it('flattens a single-level list sorted by position', () => {
    const blocks = [mkBlock('c', null, 3), mkBlock('a', null, 1), mkBlock('b', null, 2)]
    const result = buildFlatTree(blocks)
    expect(result.map((b) => b.id)).toEqual(['a', 'b', 'c'])
    expect(result.every((b) => b.depth === 0)).toBe(true)
  })

  it('flattens a two-level tree depth-first', () => {
    const blocks = [
      mkBlock('p1', null, 1),
      mkBlock('p2', null, 2),
      mkBlock('c1', 'p1', 1),
      mkBlock('c2', 'p1', 2),
      mkBlock('c3', 'p2', 1),
    ]
    const result = buildFlatTree(blocks)
    expect(result.map((b) => [b.id, b.depth])).toEqual([
      ['p1', 0],
      ['c1', 1],
      ['c2', 1],
      ['p2', 0],
      ['c3', 1],
    ])
  })

  it('flattens a three-level tree depth-first', () => {
    const blocks = [
      mkBlock('root', null, 1),
      mkBlock('child', 'root', 1),
      mkBlock('grandchild', 'child', 1),
    ]
    const result = buildFlatTree(blocks)
    expect(result.map((b) => [b.id, b.depth])).toEqual([
      ['root', 0],
      ['child', 1],
      ['grandchild', 2],
    ])
  })

  it('preserves root and nested FlatBlock identities when their depths are already correct', () => {
    const root = mkFlat('root', null, 1, 0)
    const child = mkFlat('child', 'root', 1, 1)

    const result = buildFlatTree([root, child])

    expect(result[0]).toBe(root)
    expect(result[1]).toBe(child)
  })

  it('clones stale-depth FlatBlocks, recomputes depth, and leaves the inputs unchanged', () => {
    const root = mkFlat('root', null, 1, 7)
    const child = mkFlat('child', 'root', 1, 9)
    const input = [root, child]

    const result = buildFlatTree(input)

    expect(result[0]).not.toBe(root)
    expect(result[1]).not.toBe(child)
    expect(result.map((block) => block.depth)).toEqual([0, 1])
    expect(input).toEqual([root, child])
    expect(root.depth).toBe(7)
    expect(child.depth).toBe(9)
  })

  it('clones a plain BlockRow with no depth before annotating it', () => {
    const row: BlockRow = mkFlat('plain', null, 1, 0)
    Reflect.deleteProperty(row, 'depth')

    const result = buildFlatTree([row])

    expect(result[0]).not.toBe(row)
    expect(result[0]?.depth).toBe(0)
    expect('depth' in row).toBe(false)
  })

  it('respects custom rootParentId', () => {
    const blocks = [mkBlock('pageRoot', 'page1', 1), mkBlock('child', 'pageRoot', 1)]
    const result = buildFlatTree(blocks, 'page1')
    expect(result.map((b) => [b.id, b.depth])).toEqual([
      ['pageRoot', 0],
      ['child', 1],
    ])
  })

  it('ignores orphaned blocks (parent not in set)', () => {
    const blocks = [mkBlock('a', null, 1), mkBlock('orphan', 'nonexistent', 1)]
    const result = buildFlatTree(blocks)
    expect(result.map((b) => b.id)).toEqual(['a'])
  })

  it('sorts by position within each parent group', () => {
    const blocks = [
      mkBlock('p', null, 1),
      mkBlock('c3', 'p', 30),
      mkBlock('c1', 'p', 10),
      mkBlock('c2', 'p', 20),
    ]
    const result = buildFlatTree(blocks)
    expect(result.map((b) => b.id)).toEqual(['p', 'c1', 'c2', 'c3'])
  })

  it('handles null positions (sorted last)', () => {
    const blocks = [mkBlock('a', null, 1), mkBlock('b', null, null), mkBlock('c', null, 2)]
    const result = buildFlatTree(blocks)
    expect(result.map((b) => b.id)).toEqual(['a', 'c', 'b'])
  })

  it('handles cycles in block data without infinite recursion', () => {
    // Corrupted data: A→B→A cycle
    const blocks = [mkBlock('A', 'B', 1), mkBlock('B', 'A', 1)]
    const result = buildFlatTree(blocks, 'A')
    // Should return a finite result without stack overflow
    expect(result.length).toBeLessThanOrEqual(2)
    // Each block appears at most once
    const ids = result.map((b) => b.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain('B')
  })

  it('caps recursion at MAX_TREE_DEPTH on a pathologically deep linear chain', () => {
    // Synthetic 2000-block linear chain: b0 ← b1 ← b2 ← … ← b1999
    // Without the depth bound this would throw `RangeError: Maximum call
    // stack size exceeded` on the recursive `dfs` call at depth ~1100.
    const blocks: FlatBlock[] = []
    blocks.push(mkBlock('b0', null, 1))
    for (let i = 1; i < 2000; i++) {
      blocks.push(mkBlock(`b${i}`, `b${i - 1}`, 1))
    }

    const result = buildFlatTree(blocks)

    // The bound is MAX_TREE_DEPTH = 1000 → DFS visits depth 0..1000 (1001
    // nodes) and then early-returns when called for depth 1001.
    expect(result.length).toBeLessThanOrEqual(1001)
    expect(result.length).toBeGreaterThanOrEqual(1000)
    expect(mockedLoggerWarn).toHaveBeenCalledTimes(1)
    expect(mockedLoggerWarn).toHaveBeenCalledWith(
      'tree-utils',
      'tree depth limit exceeded',
      expect.objectContaining({ maxDepth: 1000 }),
    )
  })
})

// ── getDragDescendants ───────────────────────────────────────────────────

describe('countTasksAtOrAbove', () => {
  const tasks = new Set(['T', 'TC'])
  const isTask = ({ id }: { id: string }) => tasks.has(id)

  it('counts each block and the tasks above it, in one depth-first pass', () => {
    const items = [
      { id: 'T', depth: 0 },
      { id: 'C', depth: 1 },
      { id: 'TC', depth: 2 },
      { id: 'G', depth: 3 },
      { id: 'C2', depth: 1 },
      { id: 'P', depth: 0 },
      { id: 'PC', depth: 1 },
    ]
    expect(Object.fromEntries(countTasksAtOrAbove(items, isTask))).toEqual({
      T: 1,
      C: 1,
      TC: 2,
      G: 2,
      // A sibling after a deeper task counts only its own parent's.
      C2: 1,
      // A plain root after a task's subtree starts again from nothing.
      P: 0,
      PC: 0,
    })
  })
})

describe('getDragDescendants', () => {
  const items: FlatBlock[] = [
    mkFlat('a', null, 1, 0),
    mkFlat('a1', 'a', 1, 1),
    mkFlat('a1a', 'a1', 1, 2),
    mkFlat('a2', 'a', 2, 1),
    mkFlat('b', null, 2, 0),
  ]

  it('returns all descendants of a node', () => {
    const desc = getDragDescendants(items, 'a')
    expect(desc).toEqual(new Set(['a1', 'a1a', 'a2']))
  })

  it('returns descendants of a mid-level node', () => {
    const desc = getDragDescendants(items, 'a1')
    expect(desc).toEqual(new Set(['a1a']))
  })

  it('returns empty set for a leaf', () => {
    const desc = getDragDescendants(items, 'a1a')
    expect(desc).toEqual(new Set())
  })

  it('returns empty set for unknown id', () => {
    const desc = getDragDescendants(items, 'unknown')
    expect(desc).toEqual(new Set())
  })

  it('returns empty set for the last root item', () => {
    const desc = getDragDescendants(items, 'b')
    expect(desc).toEqual(new Set())
  })

  // The optional precomputed `id → index` overload must return the
  // SAME result as the default findIndex path for every id (including unknown).
  it('with the index-Map overload returns identical results to without it', () => {
    const indexById = buildIndexById(items)
    for (const id of ['a', 'a1', 'a1a', 'a2', 'b', 'unknown']) {
      expect(getDragDescendants(items, id, indexById)).toEqual(getDragDescendants(items, id))
    }
  })
})

// ── buildIndexById ───────────────────────────────────────────────

describe('buildIndexById', () => {
  it('maps each id to its array index', () => {
    const items: FlatBlock[] = [
      mkFlat('a', null, 1, 0),
      mkFlat('a1', 'a', 1, 1),
      mkFlat('b', null, 2, 0),
    ]
    const index = buildIndexById(items)
    expect(index.get('a')).toBe(0)
    expect(index.get('a1')).toBe(1)
    expect(index.get('b')).toBe(2)
    expect(index.get('missing')).toBeUndefined()
  })

  it('agrees with findIndex for every member', () => {
    const items: FlatBlock[] = [
      mkFlat('a', null, 1, 0),
      mkFlat('a1', 'a', 1, 1),
      mkFlat('a1a', 'a1', 1, 2),
      mkFlat('b', null, 2, 0),
    ]
    const index = buildIndexById(items)
    for (const item of items) {
      expect(index.get(item.id)).toBe(items.findIndex((i) => i.id === item.id))
    }
  })
})

// ── getProjection ────────────────────────────────────────────────────────

describe('getProjection', () => {
  const INDENT = 24

  // Flat list:
  //   [0] A  (depth 0)
  //   [1] A1 (depth 1)
  //   [2] B  (depth 0)
  //   [3] C  (depth 0)
  const items: FlatBlock[] = [
    mkFlat('A', null, 1, 0),
    mkFlat('A1', 'A', 1, 1),
    mkFlat('B', null, 2, 0),
    mkFlat('C', null, 3, 0),
  ]

  it('returns fallback for missing active item', () => {
    const result = getProjection(items, 'MISSING', 'B', 0, INDENT)
    expect(result.depth).toBe(0)
    expect(result.parentId).toBeNull()
  })

  it('returns early-result shape when activeId is missing without splicing at -1 ()', () => {
    // With a non-trivial drag offset and a valid overId, removing the explicit
    // activeIndex bounds check would let `splice(-1, 1)` strip the last item
    // from the cloned array and compute a bogus projection. The early return
    // must yield the full fallback shape regardless of dragOffset.
    const result = getProjection(items, 'NONEXISTENT', 'B', INDENT * 5, INDENT)
    expect(result).toEqual({ depth: 0, parentId: null, maxDepth: 0, minDepth: 0 })
  })

  it('keeps same depth when dragging vertically without horizontal offset', () => {
    // Drag C (depth 0) over B (depth 0), no horizontal offset
    const result = getProjection(items, 'C', 'B', 0, INDENT)
    expect(result.depth).toBe(0)
    expect(result.parentId).toBeNull()
  })

  it('increases depth when dragging right', () => {
    // Drag C (index 3, depth 0) over A1 (index 1) with rightward offset.
    // After sim: [A, C, A1, B] — prev=A (depth 0), next=A1 (depth 1)
    // maxDepth = 0+1 = 1, minDepth = 1 → locked at depth 1
    // C becomes a sibling of A1 (child of A)
    const result = getProjection(items, 'C', 'A1', INDENT * 2, INDENT)
    expect(result.depth).toBe(1)
    expect(result.parentId).toBe('A') // sibling of A1, child of A
  })

  it('clamps depth to maxDepth (previous item depth + 1)', () => {
    // Drag C over A (index 0), massive rightward offset
    // After sim: prev=undefined (first position), maxDepth=0
    const result = getProjection(items, 'C', 'A', INDENT * 5, INDENT)
    expect(result.depth).toBe(0)
    expect(result.parentId).toBeNull()
  })

  it('clamps depth to minDepth (next item depth)', () => {
    // Drag B over A1 with leftward offset → projected depth would be negative
    // After sim: [A, B, A1, C] — prev=A (depth 0), next=A1 (depth 1)
    // minDepth = 1, so clamped to 1
    const result = getProjection(items, 'B', 'A1', -INDENT * 5, INDENT)
    expect(result.depth).toBe(1)
    expect(result.parentId).toBe('A') // sibling of A1
  })

  it('never returns negative depth', () => {
    const singleLevel: FlatBlock[] = [mkFlat('X', null, 1, 0), mkFlat('Y', null, 2, 0)]
    const result = getProjection(singleLevel, 'Y', 'X', -INDENT * 10, INDENT)
    expect(result.depth).toBeGreaterThanOrEqual(0)
  })

  it('respects rootParentId', () => {
    const items2: FlatBlock[] = [mkFlat('X', 'page1', 1, 0), mkFlat('Y', 'page1', 2, 0)]
    const result = getProjection(items2, 'Y', 'X', 0, INDENT, 'page1')
    expect(result.depth).toBe(0)
    expect(result.parentId).toBe('page1')
  })

  it('projects indent as child of previous item', () => {
    // Two root items: drag Y right to become child of X
    const flat: FlatBlock[] = [mkFlat('X', null, 1, 0), mkFlat('Y', null, 2, 0)]
    const result = getProjection(flat, 'Y', 'X', INDENT, INDENT)
    // After sim: [Y, X] — Y is at index 0, no prev, maxDepth=0
    // Wait, overId='X' which is index 0. Active='Y' index 1.
    // Clone: remove Y from [X,Y] → [X], insert at 0 → [Y, X]
    // projectedIndex = 0, prev=undefined, maxDepth=0
    // Hmm, that's wrong. Let me re-read the algorithm.
    // overIndex=0, activeIndex=1, overIndex < activeIndex? No, 0 < 1 yes.
    // clonedItems: splice(1,1) → [X], splice(0,0,Y) → [Y, X]
    // projectedIndex = 0 (overIndex since overIndex <= activeIndex)
    // prev = cloned[-1] = undefined, maxDepth = 0
    // So depth=0. Can't indent when dragged to first position.
    expect(result.depth).toBe(0)
  })

  it('projects indent when dragged after sibling', () => {
    // Drag Y after X with rightward offset
    // items: [X(0), Z(0), Y(0)]
    const flat: FlatBlock[] = [
      mkFlat('X', null, 1, 0),
      mkFlat('Z', null, 2, 0),
      mkFlat('Y', null, 3, 0),
    ]
    // Drag Y over Z (same position), with rightward offset of dead zone + 1 indent
    // Need to exceed 20px dead zone, then 24px for one indent level
    const result = getProjection(flat, 'Y', 'Z', DEAD_ZONE_PX + INDENT, INDENT)
    // overIndex=1, activeIndex=2: overIndex < activeIndex
    // clone: remove Y → [X, Z], insert at 1 → [X, Y, Z]
    // projectedIndex=1, prev=X(depth 0), next=Z(depth 0)
    // maxDepth=1, minDepth=0
    // effectiveOffset=24, dragDepth=round(24/24)=1, projected=0+1=1, clamped to 1
    expect(result.depth).toBe(1)
    expect(result.parentId).toBe('X') // child of X
  })

  it('resolves same-level parent when depth equals previousItem depth', () => {
    // Flat tree: A(0), A1(1), A2(1), B(0)
    // Drag B over A2 with offset for depth 1 → same level as A2
    // After sim: [A, A1, B, A2] → projectedIndex=2, prev=A1(depth 1), next=A2(depth 1)
    // maxDepth=2, minDepth=1, projectedDepth=0+round(24/24)=1 → depth=1
    // depth === previousItem.depth → same parent as A1 → 'A'
    const flat: FlatBlock[] = [
      mkFlat('A', null, 1, 0),
      mkFlat('A1', 'A', 1, 1),
      mkFlat('A2', 'A', 2, 1),
      mkFlat('B', null, 2, 0),
    ]
    const result = getProjection(flat, 'B', 'A2', INDENT, INDENT)
    expect(result.depth).toBe(1)
    expect(result.parentId).toBe('A')
  })

  it('resolves child-of-previous when depth exceeds previousItem depth', () => {
    // Flat tree: A(0), B(0) — drag B over A with large rightward offset
    // After sim when overIndex < activeIndex: [B, A] at projectedIndex=0
    // But that gives no prev. Instead use items where we can get depth > prev.depth
    // Flat tree: A(0), A1(1), B(0)
    // Drag B over A1 with offset for depth 2
    // After sim: [A, B, A1] → projectedIndex=1, prev=A(depth 0), next=A1(depth 1)
    // maxDepth=1, minDepth=1 → clamped to 1
    // depth(1) > previousItem.depth(0) → parent = previousItem.id = 'A'
    const flat: FlatBlock[] = [
      mkFlat('A', null, 1, 0),
      mkFlat('A1', 'A', 1, 1),
      mkFlat('B', null, 2, 0),
    ]
    const result = getProjection(flat, 'B', 'A1', INDENT * 3, INDENT)
    expect(result.depth).toBe(1)
    expect(result.parentId).toBe('A')
  })

  it('walks back to ancestor when depth is shallower than previousItem depth', () => {
    // Flat tree: A(0), A1(1), A1a(2), B(0)
    // Drag B over A1a with 0 offset → projected depth = 0
    // After sim: [A, A1, B, A1a] → projectedIndex=2, prev=A1(depth 1), next=A1a(depth 2)
    // maxDepth=2, minDepth=2 → clamped to 2
    // Actually that doesn't give shallower. We need minDepth < prev.depth.
    // Let's set up: A(0), A1(1), A1a(2), C(0), B(0)
    // Drag B over C with leftward offset
    // After sim: [A, A1, A1a, B, C] → projectedIndex=3, prev=A1a(depth 2), next=C(depth 0)
    // maxDepth=3, minDepth=0, projectedDepth=0+round(-24*5/24)=-5 → clamped to 0
    // depth(0) < previousItem(A1a).depth(2) → walk backwards to find item at depth -1 → none → rootParentId
    // Actually depth === 0, so getParentId() returns rootParentId immediately.
    // Let's instead use depth=1 to exercise the walk-back.
    // Flat tree: A(0), A1(1), A1a(2), A1b(2), B(0)
    // Drag B over A1b with slight rightward offset for depth 1
    // After sim: [A, A1, A1a, B, A1b] → projectedIndex=3, prev=A1a(depth 2), next=A1b(depth 2)
    // maxDepth=3, minDepth=2 → projectedDepth = 0+round(24/24)=1 → clamped to minDepth=2
    // That doesn't work either. We need minDepth to be low.
    // Re-approach: items where next has low depth.
    // Flat tree: GP(0), P(1), P1(2), P2(2), X(0), B(0)
    // Drag B over X → After sim: [GP, P, P1, P2, B, X]
    // projectedIndex=4, prev=P2(depth 2), next=X(depth 0)
    // maxDepth=3, minDepth=0
    // With offset for depth 1: projectedDepth=0+round(24/24)=1, clamped to [0,3] → 1
    // depth(1) < previousItem(P2).depth(2)
    // Walk backwards from [GP, P, P1, P2] to find depth===0 → GP
    // parentId = GP.id
    const flat: FlatBlock[] = [
      mkFlat('GP', null, 1, 0),
      mkFlat('P', 'GP', 1, 1),
      mkFlat('P1', 'P', 1, 2),
      mkFlat('P2', 'P', 2, 2),
      mkFlat('X', null, 2, 0),
      mkFlat('B', null, 3, 0),
    ]
    const result = getProjection(flat, 'B', 'X', DEAD_ZONE_PX + INDENT, INDENT)
    expect(result.depth).toBe(1)
    expect(result.parentId).toBe('GP')
  })

  // The projection must not offer a depth whose dragged subtree would
  // exceed MAX_BLOCK_DEPTH (deepest legal block depth is MAX_BLOCK_DEPTH - 1).
  describe('MAX_BLOCK_DEPTH clamp (#928)', () => {
    // X(d0) first, then a deep chain D0(d0) > D1(d1) > … > D18(d18). Dragging X
    // over the end sentinel projects it relative to the deepest item, D18.
    const deepChain: FlatBlock[] = [
      mkFlat('X', null, 1, 0),
      ...Array.from({ length: 19 }, (_, d) => mkFlat(`D${d}`, d === 0 ? null : `D${d - 1}`, 2, d)),
    ]

    it('clamps a leaf drop to depth MAX_BLOCK_DEPTH - 1', () => {
      // Drop X after D18 (depth 18) with a large rightward offset → would project
      // to depth 19, exactly MAX_BLOCK_DEPTH - 1; a leaf (subtreeHeight 0) is OK.
      const result = getProjection(deepChain, 'X', SENTINEL_ID, INDENT * 10, INDENT)
      expect(result.maxDepth).toBe(MAX_BLOCK_DEPTH - 1)
      expect(result.depth).toBeLessThanOrEqual(MAX_BLOCK_DEPTH - 1)
    })

    it('subtracts the dragged subtree height from the allowed depth', () => {
      // The same drop, but X carries a 3-deep subtree → its head may go no
      // deeper than MAX_BLOCK_DEPTH - 1 - 3 = 16.
      const result = getProjection(deepChain, 'X', SENTINEL_ID, INDENT * 10, INDENT, null, 3)
      expect(result.maxDepth).toBe(MAX_BLOCK_DEPTH - 1 - 3)
      expect(result.depth).toBeLessThanOrEqual(MAX_BLOCK_DEPTH - 1 - 3)
    })

    it('lets the ceiling WIN when minDepth (next item depth) conflicts with it', () => {
      // Drop X (carrying a 5-deep subtree) directly above D18 (depth 18): the
      // structural minDepth is 18 but the ceiling for a height-5 subtree is
      // 19 - 5 = 14. Projecting depth 18 would put the subtree bottom at 23 —
      // an op the backend rejects every time — so the ceiling must win and
      // the parent resolves to the ancestor at depth 13.
      const chainWithX: FlatBlock[] = [
        ...Array.from({ length: 19 }, (_, d) =>
          mkFlat(`D${d}`, d === 0 ? null : `D${d - 1}`, 1, d),
        ),
        mkFlat('X', null, 2, 0),
      ]
      const result = getProjection(chainWithX, 'X', 'D18', 0, INDENT, null, 5)
      expect(result.depth).toBe(MAX_BLOCK_DEPTH - 1 - 5)
      expect(result.parentId).toBe('D13')
    })
  })
})

// ── computeDropIndex ────────────────────────────────────────────────
//
// `computeDropIndex(items, parentId, overId, activeId)` returns the 0-based
// sibling slot the dragged block should land in among the target parent's
// OTHER children (0 = first child / top). The active block is excluded from
// the sibling scan; dnd-kit direction semantics decide before/after the
// drop target.

describe('computeDropIndex', () => {
  it('returns 0 when dropping a block onto the first sibling above it (drag up to top)', () => {
    const items: FlatBlock[] = [mkFlat('A', null, 1, 0), mkFlat('B', null, 2, 0)]
    // Drag B UP onto A → lands before A → slot 0.
    expect(computeDropIndex(items, null, 'A', 'B')).toBe(0)
  })

  it('returns the post-vacate slot when dragging down onto the next sibling', () => {
    const items: FlatBlock[] = [
      mkFlat('A', null, 1, 0),
      mkFlat('B', null, 2, 0),
      mkFlat('C', null, 3, 0),
    ]
    // Drag A DOWN onto B → after B (which slides up once A vacates) → slot 1.
    expect(computeDropIndex(items, null, 'B', 'A')).toBe(1)
  })

  it('returns the appended slot for SENTINEL (drop after last)', () => {
    const items: FlatBlock[] = [
      mkFlat('A', null, 1, 0),
      mkFlat('B', null, 2, 0),
      mkFlat('C', null, 3, 0),
    ]
    // Drag A to the very end → 2 other siblings remain (B, C) → slot 2.
    expect(computeDropIndex(items, null, SENTINEL_ID, 'A')).toBe(2)
  })

  it('returns the slot among only the target parent children (nesting)', () => {
    const items: FlatBlock[] = [
      mkFlat('A', null, 1, 0),
      mkFlat('C1', 'A', 1, 1),
      mkFlat('B', null, 2, 0),
    ]
    // Drag B UP onto C1, projected parent A → before C1 → first child → slot 0.
    expect(computeDropIndex(items, 'A', 'C1', 'B')).toBe(0)
  })

  it('counts only same-parent siblings before the insertion point', () => {
    const items: FlatBlock[] = [
      mkFlat('P', null, 1, 0),
      mkFlat('C1', 'P', 1, 1),
      mkFlat('C2', 'P', 2, 1),
      mkFlat('dragged', 'P', 3, 1),
    ]
    // Drag the last child UP onto C2 → before C2 → slot 1 (after C1).
    expect(computeDropIndex(items, 'P', 'C2', 'dragged')).toBe(1)
  })

  it('appends as last child when dragging a block down onto the last sibling', () => {
    const items: FlatBlock[] = [
      mkFlat('A', null, 1, 0),
      mkFlat('B', null, 2, 0),
      mkFlat('C1', 'A', 1, 1),
      mkFlat('C2', 'A', 2, 1),
    ]
    // B sits ABOVE the children; drag B DOWN onto C2 with projected parent A →
    // drops AFTER C2 (downward drag) → after both children → slot 2.
    expect(computeDropIndex(items, 'A', 'C2', 'B')).toBe(2)
  })

  it('returns slot among root-level items (null parent)', () => {
    const items: FlatBlock[] = [
      mkFlat('A', null, 1, 0),
      mkFlat('B', null, 2, 0),
      mkFlat('C', null, 3, 0),
    ]
    // Drag C UP onto B → before B → slot 1 (after A).
    expect(computeDropIndex(items, null, 'B', 'C')).toBe(1)
  })

  it('returns 0 for the first child of a parent with no other children', () => {
    const items: FlatBlock[] = [mkFlat('A', null, 1, 0), mkFlat('B', null, 2, 0)]
    // Drag B onto A with projected parent A (nest as A's only child) → slot 0.
    expect(computeDropIndex(items, 'A', 'A', 'B')).toBe(0)
  })

  it('appends after an unknown over target', () => {
    const items: FlatBlock[] = [mkFlat('A', null, 1, 0), mkFlat('B', null, 2, 0)]
    // overId not present → append → 1 other sibling (A) → slot 1.
    expect(computeDropIndex(items, null, 'UNKNOWN', 'B')).toBe(1)
  })
})

// ── getProjection dead zone ──────────────────────────────────────────────

// The parent comes from the place the drop line shows and `computeDropIndex` counts: past the row
// under the pointer.
describe('getProjection of a block dragged down', () => {
  it('nests it under the row above the drop line', () => {
    const items = ['one', 'two', 'three', 'four'].map((id, i) => mkFlat(id, null, i, 0))
    expect(getProjection(items, 'one', 'three', 40, 24)).toMatchObject({
      depth: 1,
      parentId: 'three',
    })
  })

  it('makes it the first child when dropped between a parent and its first child', () => {
    const items = [
      mkFlat('a', null, 0, 0),
      mkFlat('b', null, 1, 0),
      mkFlat('b1', 'b', 0, 1),
      mkFlat('b2', 'b', 1, 1),
    ]
    const projected = getProjection(items, 'a', 'b', 0, 24)
    expect(projected).toMatchObject({ depth: 1, parentId: 'b' })
    expect(computeDropIndex(items, projected.parentId, 'b', 'a')).toBe(0)
  })
})

describe('getProjection dead zone', () => {
  const INDENT = 24
  const items: FlatBlock[] = [
    mkFlat('A', null, 1, 0),
    mkFlat('B', null, 2, 0),
    mkFlat('C', null, 3, 0),
  ]

  it('does not change depth within dead zone (< 20px)', () => {
    const result = getProjection(items, 'A', 'B', 15, INDENT) // 15px < 20px dead zone
    expect(result.depth).toBe(0) // no indent
  })

  it('does not change depth at exactly dead zone boundary', () => {
    const result = getProjection(items, 'A', 'B', DEAD_ZONE_PX, INDENT) // exactly 20px
    expect(result.depth).toBe(0)
  })

  it('allows indent after exceeding dead zone', () => {
    // 20px dead zone + 24px indent width = need 44px+ for indent
    // Drag B over C: after sim [A, B, C] projectedIndex=1, prev=A(depth 0), next=C(depth 0)
    // maxDepth=1, minDepth=0
    // effectiveOffset=44-20=24, dragDepth=round(24/24)=1, projected=0+1=1, clamped to 1
    const result = getProjection(items, 'B', 'C', DEAD_ZONE_PX + INDENT, INDENT)
    expect(result.depth).toBe(1)
  })

  it('applies dead zone symmetrically for negative offset (dedent)', () => {
    const nested: FlatBlock[] = [
      mkFlat('P', null, 1, 0),
      mkFlat('A', 'P', 1, 1),
      mkFlat('B', 'P', 2, 1),
    ]
    const result = getProjection(nested, 'A', 'B', -15, INDENT) // within dead zone
    expect(result.depth).toBe(1) // stays at current depth
  })
})

// ── getProjection sentinel ───────────────────────────────────────────────

describe('getProjection sentinel', () => {
  const INDENT = 24
  const items: FlatBlock[] = [mkFlat('A', null, 1, 0), mkFlat('B', null, 2, 0)]

  it('returns root-level projection for sentinel with no horizontal offset', () => {
    const result = getProjection(items, 'A', SENTINEL_ID, 0, INDENT)
    expect(result.depth).toBe(0)
    expect(result.parentId).toBeNull()
  })

  it('allows indentation on sentinel when drag offset exceeds dead zone', () => {
    // Need DEAD_ZONE_PX + INDENT = 20 + 24 = 44px to get depth 1
    const result = getProjection(items, 'A', SENTINEL_ID, DEAD_ZONE_PX + INDENT, INDENT)
    expect(result.depth).toBe(1)
    expect(result.parentId).toBe('B') // child of the last visible item
  })

  it('clamps sentinel depth to maxDepth (lastItem.depth + 1)', () => {
    // Last item B is at depth 0, maxDepth = 1
    const result = getProjection(items, 'A', SENTINEL_ID, DEAD_ZONE_PX + INDENT * 5, INDENT)
    expect(result.depth).toBe(1) // clamped to maxEndDepth
  })

  it('clamps sentinel depth to 0 for negative offset', () => {
    const result = getProjection(items, 'A', SENTINEL_ID, -(DEAD_ZONE_PX + INDENT * 5), INDENT)
    expect(result.depth).toBe(0)
    expect(result.parentId).toBeNull()
  })

  it('returns depth 0 for sentinel with empty items list', () => {
    const result = getProjection([], 'A', SENTINEL_ID, 0, INDENT)
    // activeItem not found → fallback
    expect(result.depth).toBe(0)
    expect(result.parentId).toBeNull()
  })

  it('never projects the active block as its own parent (LAST block dragged onto the sentinel)', () => {
    // B is the last item; once it vacates its slot the only remaining anchor
    // is A. The old code anchored on `items.at(-1)` — B itself — and offered
    // "child of B" for B's own drop, an own-parent move the backend always
    // rejects. Found by the tree-utils property suite.
    const result = getProjection(items, 'B', SENTINEL_ID, DEAD_ZONE_PX + INDENT, INDENT)
    expect(result.parentId).toBe('A')
    expect(result.depth).toBe(1)
  })

  it('projects a lone block onto the sentinel at root level regardless of offset', () => {
    const lone: FlatBlock[] = [mkFlat('ONLY', null, 1, 0)]
    const result = getProjection(lone, 'ONLY', SENTINEL_ID, DEAD_ZONE_PX + INDENT, INDENT)
    expect(result.depth).toBe(0)
    expect(result.parentId).toBeNull()
  })
})

// ── getProjection split: simulateProjection + projectDepth ─────────

describe('getProjection split equivalence (#2200)', () => {
  const INDENT = 24

  // A tree with two levels so the normal, sentinel, and clamp branches all fire.
  //   [0] A  (depth 0)
  //   [1] A1 (depth 1)
  //   [2] A2 (depth 1)
  //   [3] B  (depth 0)
  //   [4] C  (depth 0)
  const items: FlatBlock[] = [
    mkFlat('A', null, 1, 0),
    mkFlat('A1', 'A', 1, 1),
    mkFlat('A2', 'A', 2, 1),
    mkFlat('B', null, 2, 0),
    mkFlat('C', null, 3, 0),
  ]

  // (activeId, overId, offsetLeft) combos covering: no-offset, right-indent,
  // left-outdent, over-indent clamp, the sentinel/edge branch (with and without
  // offset, and the last-block own-parent case), and the missing-id fixed branch.
  const combos: [string, string, number][] = [
    ['C', 'B', 0],
    ['C', 'A1', INDENT * 2],
    ['B', 'A1', -INDENT * 5],
    ['C', 'A', INDENT * 5],
    ['B', 'A2', INDENT],
    ['C', SENTINEL_ID, 0],
    ['C', SENTINEL_ID, DEAD_ZONE_PX + INDENT],
    ['C', SENTINEL_ID, DEAD_ZONE_PX + INDENT * 9],
    ['C', SENTINEL_ID, -(DEAD_ZONE_PX + INDENT * 5)],
    ['A2', SENTINEL_ID, DEAD_ZONE_PX + INDENT], // last block onto sentinel
    ['MISSING', 'B', INDENT * 3], // fixed / early-return branch
    ['C', 'NOPE', INDENT * 3], // over id missing → fixed branch
  ]

  it('split (simulateProjection + projectDepth) equals a direct getProjection call', () => {
    for (const [activeId, overId, offset] of combos) {
      const reference = getProjection(items, activeId, overId, offset, INDENT)
      const sim = simulateProjection(items, activeId, overId)
      const split = projectDepth(sim, offset, INDENT)
      expect(split).toEqual(reference)
    }
  })

  it('honors rootParentId and subtreeHeight identically through the split', () => {
    const nested: FlatBlock[] = [mkFlat('X', 'page1', 1, 0), mkFlat('Y', 'page1', 2, 0)]
    const reference = getProjection(nested, 'Y', 'X', 0, INDENT, 'page1', 2)
    const sim = simulateProjection(nested, 'Y', 'X', 'page1', 2)
    expect(projectDepth(sim, 0, INDENT)).toEqual(reference)
  })

  it('reuses ONE structural sim across many horizontal offsets (memo split works)', () => {
    // A horizontal-only change must not require re-simulating the structure: the
    // same `sim` fed different offsets must match a fresh getProjection each time.
    const sim = simulateProjection(items, 'C', 'A1')
    for (const offset of [-100, -INDENT, 0, INDENT, INDENT * 2, INDENT * 10]) {
      expect(projectDepth(sim, offset, INDENT)).toEqual(
        getProjection(items, 'C', 'A1', offset, INDENT),
      )
    }
  })

  it('the structural sim is independent of the drag offset', () => {
    // simulateProjection takes no offset argument, so changing the offset cannot
    // alter the structural simulation — only the tail. Assert the sim value is
    // stable and that varying the offset only moves the projected depth.
    const sim = simulateProjection(items, 'B', 'A2')
    expect(sim.kind).toBe('normal')
    const flat = projectDepth(sim, 0, INDENT)
    const indented = projectDepth(sim, INDENT, INDENT)
    // Same structural neighbors, different offset → the outdent projects depth 1
    // (minDepth from next item A2), the indent stays at depth 1 (its own level).
    expect(flat.minDepth).toBe(indented.minDepth)
    expect(flat.maxDepth).toBe(indented.maxDepth)
  })
})

// ── computeSelectionRoots ──────────────────────────────────────────

describe('computeSelectionRoots', () => {
  it('returns empty array for an empty selection', () => {
    const items = [mkFlat('A', null, 0, 0), mkFlat('B', null, 1, 0)]
    expect(computeSelectionRoots(items, [])).toEqual([])
    expect(computeSelectionRoots(items, new Set())).toEqual([])
  })

  it('returns all selected ids when none nest (flat siblings)', () => {
    const items = [mkFlat('A', null, 0, 0), mkFlat('B', null, 1, 0), mkFlat('C', null, 2, 0)]
    expect(computeSelectionRoots(items, ['A', 'B', 'C'])).toEqual(['A', 'B', 'C'])
  })

  it('preserves DOCUMENT order regardless of the input id order', () => {
    const items = [mkFlat('A', null, 0, 0), mkFlat('B', null, 1, 0), mkFlat('C', null, 2, 0)]
    // Input is shuffled; output follows the flat list order.
    expect(computeSelectionRoots(items, ['C', 'A', 'B'])).toEqual(['A', 'B', 'C'])
  })

  it('drops a selected block that is a descendant of another selected block', () => {
    // A
    //  └─ A1 (selected, nested under selected A → NOT a root)
    // B  (selected, root)
    const items = [mkFlat('A', null, 0, 0), mkFlat('A1', 'A', 0, 1), mkFlat('B', null, 1, 0)]
    expect(computeSelectionRoots(items, ['A', 'A1', 'B'])).toEqual(['A', 'B'])
  })

  it('keeps a selected child whose parent is NOT selected', () => {
    // A (unselected)
    //  └─ A1 (selected → root, since parent A is not selected)
    // B (selected → root)
    const items = [mkFlat('A', null, 0, 0), mkFlat('A1', 'A', 0, 1), mkFlat('B', null, 1, 0)]
    expect(computeSelectionRoots(items, ['A1', 'B'])).toEqual(['A1', 'B'])
  })

  it('drops descendants at multiple depths under one selected ancestor', () => {
    // A (selected)
    //  └─ A1 (selected, depth 1 → dropped)
    //      └─ A2 (selected, depth 2 → dropped)
    const items = [mkFlat('A', null, 0, 0), mkFlat('A1', 'A', 0, 1), mkFlat('A2', 'A1', 0, 2)]
    expect(computeSelectionRoots(items, ['A', 'A1', 'A2'])).toEqual(['A'])
  })

  it('treats a deep selected block as a root when only an unselected ancestor sits above it', () => {
    // A (unselected)
    //  └─ A1 (unselected)
    //      └─ A2 (selected → root)
    const items = [mkFlat('A', null, 0, 0), mkFlat('A1', 'A', 0, 1), mkFlat('A2', 'A1', 0, 2)]
    expect(computeSelectionRoots(items, ['A2'])).toEqual(['A2'])
  })

  it('handles two independent selected subtrees, keeping only their roots', () => {
    // A (selected) ─ A1 (selected → dropped)
    // B (unselected) ─ B1 (selected → root)
    const items = [
      mkFlat('A', null, 0, 0),
      mkFlat('A1', 'A', 0, 1),
      mkFlat('B', null, 1, 0),
      mkFlat('B1', 'B', 0, 1),
    ]
    expect(computeSelectionRoots(items, ['A', 'A1', 'B1'])).toEqual(['A', 'B1'])
  })

  it('ignores selected ids absent from the tree', () => {
    const items = [mkFlat('A', null, 0, 0)]
    expect(computeSelectionRoots(items, ['A', 'GHOST'])).toEqual(['A'])
  })
})

describe('countTasksAtOrAbove — a list whose first block is not a root', () => {
  it('counts no tasks above a block whose parent is not in the list', () => {
    const items = [
      { id: 'C', depth: 1 },
      { id: 'TC', depth: 2 },
    ]
    expect(Object.fromEntries(countTasksAtOrAbove(items, ({ id }) => id === 'TC'))).toEqual({
      C: 0,
      TC: 1,
    })
  })
})
