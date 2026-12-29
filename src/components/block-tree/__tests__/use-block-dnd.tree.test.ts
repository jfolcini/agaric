/**
 * useBlockDnD over the real tree maths: where a drop on a nested tree lands.
 * `use-block-dnd.test.ts` pins the handlers with `tree-utils` mocked.
 */

import { act, fireEvent, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { useBlockDnD } from '@/components/block-tree/use-block-dnd'
import { consumePreDragFocus } from '@/lib/pre-drag-focus'
import { type FlatBlock, MAX_BLOCK_DEPTH } from '@/lib/tree-utils'
import type { MountedBlocks } from '@/lib/zoom-scope'

type Params = Parameters<typeof useBlockDnD>[0]

/** Blocks from an outline: two spaces a level, one id a line. */
function outline(text: string): FlatBlock[] {
  const open: string[] = []
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line, position) => {
      const id = line.trim()
      const depth = (line.length - line.trimStart().length) / 2
      open[depth] = id
      return makeBlock({ id, depth, parent_id: open[depth - 1] ?? null, position })
    })
}

const TREE = outline(`
A
  A1
  A2
B
  B1
C
D`)

function drag(over: Partial<Params> & { shown?: FlatBlock[] } = {}) {
  const { shown, ...rest } = over
  const blocks = rest.blocks ?? TREE
  const params: Params = {
    blocks,
    collapsedVisible: (shown ?? blocks) as readonly FlatBlock[] as MountedBlocks,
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
  const hook = renderHook((props: Params) => useBlockDnD(props), { initialProps: params })
  const activatorEvent = { type: 'pointerdown', target: null }
  return {
    params,
    hook,
    state: () => hook.result.current,
    start: (id: string) =>
      act(() => hook.result.current.handleDragStart({ active: { id }, activatorEvent } as never)),
    to: (id: string | null, x = 0) =>
      act(() => {
        hook.result.current.handleDragMove({ delta: { x } } as never)
        hook.result.current.handleDragOver({ over: id === null ? null : { id } } as never)
      }),
    drop: async () => {
      const { activeId, overId } = hook.result.current
      await act(async () =>
        hook.result.current.handleDragEnd({
          active: { id: activeId },
          over: overId === null ? null : { id: overId },
          activatorEvent,
          delta: { x: 0, y: 0 },
        } as never),
      )
    },
  }
}

beforeEach(() => {
  consumePreDragFocus()
})

afterEach(() => {
  document.documentElement.style.removeProperty('--indent-width')
})

describe('one block', () => {
  it('lands past the section a folded heading hides when dropped after it', async () => {
    const blocks = outline('X\nH\nS1\nS2\nY')
    const { params, start, to, drop } = drag({
      blocks,
      shown: blocks.filter(({ id }) => !id.startsWith('S')),
      foldedSiblings: (id) => (id === 'H' ? ['S1', 'S2'] : []),
    })
    start('X')
    to('H')
    await drop()
    // Of H, S1, S2 and Y, the slot before Y.
    expect(params.reorder).toHaveBeenCalledExactlyOnceWith('X', 3)
  })

  it('projects no landing while it is over nothing', () => {
    const { start, to, state } = drag()
    start('C')
    to('A')
    expect(state().projected).not.toBeNull()
    to(null)
    expect(state().projected).toBeNull()
  })

  it('is a drag of one, whatever is selected elsewhere', () => {
    const { start, state } = drag({ selectedBlockIds: ['A', 'B'] })
    expect([state().isMultiDrag, state().dragRoots]).toEqual([false, []])
    start('C')
    expect([state().isMultiDrag, state().dragRoots]).toEqual([false, []])
  })

  it('takes a level for the width a level has on screen, and for the default where that is zero', () => {
    const { start, to, state } = drag()
    document.documentElement.style.setProperty('--indent-width', '80px')
    start('C')
    to('C', 35)
    expect(state().projected?.depth).toBe(0)

    document.documentElement.style.setProperty('--indent-width', '0px')
    start('C')
    to('C', 35)
    expect(state().projected?.depth).toBe(1)
  })

  it('starts with no indent from the drag before', async () => {
    const { start, to, drop, state } = drag()
    start('C')
    to('C', 35)
    expect(state().projected?.depth).toBe(1)
    await drop()
    start('C')
    expect(state().projected?.depth).toBe(0)
  })
})

describe('the deepest a drop may go', () => {
  /** A chain of `levels` blocks, each the child of the one before. */
  const chain = (prefix: string, levels: number) =>
    Array.from({ length: levels }, (_, i) => `${'  '.repeat(i)}${prefix}${i}`).join('\n')

  it('leaves room for the subtree the block carries, measured from the block', () => {
    const blocks = outline(`${chain('P', MAX_BLOCK_DEPTH)}\nT\n  T1\n    T2\n    T3\n  T4`)
    const { start, to, state } = drag({ blocks })
    start('T')
    to('T', 10_000)
    expect(state().projected?.depth).toBe(MAX_BLOCK_DEPTH - 1 - 2)
    act(() => state().handleDragCancel())

    // T1 is a level down already, and carries one more.
    start('T1')
    to('T1', 10_000)
    expect(state().projected?.maxDepth).toBe(1)
    to('T', 10_000)
    expect(state().projected?.depth).toBe(MAX_BLOCK_DEPTH - 1 - 1)
  })

  it('leaves room for the tallest of several', () => {
    const blocks = outline(`${chain('P', MAX_BLOCK_DEPTH)}\nQ\nT\n  T1\n    T2`)
    const { start, to, state } = drag({ blocks, selectedBlockIds: ['Q', 'T'] })
    start('Q')
    to('Q', 10_000)
    expect(state().dragRoots).toEqual(['Q', 'T'])
    expect(state().projected?.depth).toBe(MAX_BLOCK_DEPTH - 1 - 2)
  })
})

describe('the row a drag is over', () => {
  // `A` is one line high, `B` four, and the lifted card one.
  const rows = new Map([
    ['A', { top: 100, height: 20 }],
    ['B', { top: 120, height: 80 }],
    ['C', { top: 260, height: 20 }],
  ])
  const box = ({ top, height }: { top: number; height: number }) => ({
    top,
    height,
    bottom: top + height,
    left: 200,
    right: 600,
    width: 400,
  })
  const overAt = (y: number | null, { x = 210, lifted = 'C' } = {}) => {
    const { hook } = drag()
    const hits = hook.result.current.collisionDetection({
      active: { id: lifted },
      pointerCoordinates: y === null ? null : { x, y },
      droppableRects: new Map([...rows].map(([id, row]) => [id, box(row)])),
      droppableContainers: [...rows.keys()].map((id) => ({ id })),
      // Nowhere near the pointer, as where ticked rows above the lifted one left the list.
      collisionRect: box({ top: 900, height: 20 }),
    } as unknown as Parameters<typeof hook.result.current.collisionDetection>[0])
    return hits[0]?.id
  }

  it('is the one at the height of the pointer, tall or not', () => {
    expect(overAt(110)).toBe('A')
    expect(overAt(125)).toBe('B')
    expect(overAt(195)).toBe('B')
    expect(overAt(270)).toBe('C')
  })

  it('is found from a grip that hangs left of the rows', () => {
    expect(overAt(125, { x: 150 })).toBe('B')
    // The lifted row's own place is not known: only a pointer on a row is over it.
    expect(overAt(125, { x: 210, lifted: 'GONE' })).toBe('B')
  })

  it('is the nearest to the pointer between rows and past the last', () => {
    expect(overAt(210)).toBe('B')
    expect(overAt(220)).toBe('C')
    expect(overAt(700)).toBe('C')
    expect(overAt(10)).toBe('A')
  })

  it('is the nearest to the lifted row in a drag by the keyboard', () => {
    expect(overAt(null)).toBe('C')
  })
})

it('keeps where the lifted row stood, for a pointer’s drag alone', () => {
  const row = document.createElement('div')
  row.className = 'sortable-block'
  row.innerHTML = '<button></button>'
  row.getBoundingClientRect = () => new DOMRect(0, 340, 100, 20)
  const { hook } = drag()
  const start = (type: string) =>
    act(() =>
      hook.result.current.handleDragStart({
        active: { id: 'A' },
        activatorEvent: { type, target: row.firstElementChild },
      } as never),
    )
  start('pointerdown')
  expect(hook.result.current.liftedTop).toBe(340)
  start('keydown')
  expect(hook.result.current.liftedTop).toBeNull()
})

describe('Escape', () => {
  /** Whether the view around the tree finds the key taken. */
  const taken = (key: string): boolean => {
    let prevented = false
    const read = (e: Event) => (prevented = e.defaultPrevented)
    document.body.addEventListener('keydown', read, { once: true })
    fireEvent.keyDown(document.body, { key })
    return prevented
  }

  it('is the drag’s own from its start to its end, and no other key is', () => {
    const { start, state, hook } = drag()
    expect(taken('Escape')).toBe(false)
    start('C')
    expect(taken('Escape')).toBe(true)
    expect(taken('Enter')).toBe(false)
    act(() => state().handleDragCancel())
    expect(taken('Escape')).toBe(false)

    start('C')
    hook.unmount()
    expect(taken('Escape')).toBe(false)
  })
})

describe('the focus', () => {
  it('goes back to the block edited when the drag began, not when the tree was drawn', async () => {
    const { params, hook, start, to, drop } = drag()
    hook.rerender({ ...params, rovingEditor: { activeBlockId: 'B' } })
    start('C')
    expect(params.handleFlush).toHaveBeenCalledOnce()
    to(null)
    await drop()
    expect(vi.mocked(params.setFocused).mock.calls).toEqual([[null], ['B']])
  })

  it('is left alone by a drop over nothing when no block was edited', async () => {
    const { params, start, to, drop } = drag()
    start('C')
    to(null)
    await drop()
    expect(params.setFocused).not.toHaveBeenCalled()
  })

  it('goes back through the setter of the last render when the drag is cancelled', () => {
    const { params, hook, start, state } = drag({ rovingEditor: { activeBlockId: 'B' } })
    const setFocused = vi.fn()
    hook.rerender({ ...params, setFocused })
    start('C')
    act(() => state().handleDragCancel())
    expect(setFocused).toHaveBeenLastCalledWith('B')
  })
})
