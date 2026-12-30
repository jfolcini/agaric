/**
 * commit: a canvas gesture's snapshot, its diff into writes, and the write itself: one
 * undo step, or the cards put back where the gesture found them. Over the mock backend.
 */

import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  SCOPE,
  seedCanvas,
  storedRect,
  withBackend,
} from '@/components/canvas/__tests__/canvas-fixtures'
import { beginGesture, cancelGesture, commitGesture, writesSince } from '@/components/canvas/commit'
import type { SceneCard } from '@/components/canvas/engine/scene'
import { shifted } from '@/components/canvas/engine/sessions'
import { CanvasStore } from '@/components/canvas/engine/store'
import { t } from '@/lib/i18n'
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

const rec = (id: string, x: number, y: number) => ({ id, x, y, w: 240, h: 120 })

/** A canvas of Alpha at (0, 0) and Beta at (400, 0), with Gamma unplaced, and a store drawing it. */
function board() {
  const { pageId, ids } = seedCanvas([
    ['Alpha', '[0,0,240,120]'],
    ['Beta', '[400,0,240,120]'],
    ['Gamma'],
  ])
  const [alpha = '', beta = '', gamma = ''] = ids
  const store = new CanvasStore()
  store.reconcile([rec(alpha, 0, 0), rec(beta, 400, 0), rec(gamma, 680, 0)])
  return { pageId, alpha, beta, gamma, store }
}

const undoStack = (pageId: string) => useUndoStore.getState().pages.get(pageId)?.undoStack ?? []

beforeEach(() => {
  vi.clearAllMocks()
  seedBlocks()
  useSpaceStore.setState({ currentSpaceId: SCOPE.space_id })
  useUndoStore.setState({ pages: new Map() })
  withBackend()
})

describe('writesSince', () => {
  it('writes the rect of each card that differs from the snapshot, and of no other', () => {
    const snapshot = new Map([
      ['A', rec('A', 0, 0)],
      ['B', rec('B', 400, 0)],
      ['C', rec('C', 0, 300)],
      ['D', rec('D', 9, 9)],
    ])
    const cards = new Map([
      ['A', rec('A', 200, 100)],
      // The same place in a new record: nothing to write.
      ['B', rec('B', 400, 0)],
      ['C', { ...rec('C', 0, 300), w: 300 }],
      // D left the canvas mid-gesture; E was never in the gesture.
      ['E', rec('E', 1, 1)],
    ])

    expect(writesSince(snapshot, cards)).toEqual([
      { blockId: 'A', key: 'canvas_rect', value: '[200,100,240,120]' },
      { blockId: 'C', key: 'canvas_rect', value: '[0,300,300,120]' },
    ])
  })
})

describe('writesSince connectors', () => {
  it('writes each connector added or changed on a card, by its target’s key, and leaves the rest', () => {
    const snapshot = new Map<string, SceneCard>([
      ['A', { ...rec('A', 0, 0), edges: new Map([['C', '{}']]) }],
      ['B', rec('B', 400, 0)],
    ])
    const cards = new Map<string, SceneCard>([
      [
        'A',
        {
          ...rec('A', 0, 0),
          edges: new Map([
            ['C', '{"ends":"both"}'],
            ['B', '{}'],
          ]),
        },
      ],
      ['B', { ...rec('B', 400, 0), edges: new Map() }],
    ])

    expect(writesSince(snapshot, cards)).toEqual([
      { blockId: 'A', key: 'canvas_edge_C', value: '{"ends":"both"}' },
      { blockId: 'A', key: 'canvas_edge_B', value: '{}' },
    ])
  })

  it('writes only the rect of a card that moved, not the connectors it kept', () => {
    const edges = new Map([['B', '{ "line": "dashed" }']])
    const snapshot = new Map<string, SceneCard>([['A', { ...rec('A', 0, 0), edges }]])
    const cards = new Map<string, SceneCard>([['A', { ...rec('A', 50, 20), edges }]])

    expect(writesSince(snapshot, cards)).toEqual([
      { blockId: 'A', key: 'canvas_rect', value: '[50,20,240,120]' },
    ])
  })
})

describe('writesSince connector removed', () => {
  it('deletes the key of each connector a card dropped, and only that one', () => {
    const snapshot = new Map<string, SceneCard>([
      [
        'A',
        {
          ...rec('A', 0, 0),
          edges: new Map([
            ['B', '{}'],
            ['C', '{"line":"dotted"}'],
          ]),
        },
      ],
      ['B', { ...rec('B', 400, 0), edges: new Map([['A', '{}']]) }],
    ])
    const cards = new Map<string, SceneCard>([
      ['A', { ...rec('A', 0, 0), edges: new Map([['C', '{"line":"dotted"}']]) }],
      ['B', rec('B', 400, 0)],
    ])

    expect(writesSince(snapshot, cards)).toEqual([
      { blockId: 'A', key: 'canvas_edge_B', value: null },
      { blockId: 'B', key: 'canvas_edge_A', value: null },
    ])
  })
})

describe('writesSince shape and colour', () => {
  it('writes each shape or colour that changed, and deletes the key of one back at its default', () => {
    const snapshot = new Map<string, SceneCard>([
      ['A', rec('A', 0, 0)],
      ['B', { ...rec('B', 400, 0), shape: 'diamond', color: 'rose' }],
      ['C', { ...rec('C', 0, 300), color: 'blue' }],
    ])
    const cards = new Map<string, SceneCard>([
      ['A', { ...rec('A', 0, 0), shape: 'ellipse', color: 'amber' }],
      ['B', rec('B', 400, 0)],
      ['C', { ...rec('C', 0, 300), color: 'blue' }],
    ])

    expect(writesSince(snapshot, cards)).toEqual([
      { blockId: 'A', key: 'canvas_shape', value: 'ellipse' },
      { blockId: 'A', key: 'canvas_color', value: 'amber' },
      { blockId: 'B', key: 'canvas_shape', value: null },
      { blockId: 'B', key: 'canvas_color', value: null },
    ])
  })
})

describe('beginGesture', () => {
  it('snapshots the records of the cards it names and holds off reads until it ends', () => {
    const { store, alpha, beta } = board()

    const gesture = beginGesture(store, [alpha, 'NOT-A-CARD'])

    expect([...(gesture?.snapshot ?? [])]).toEqual([[alpha, store.cards.get(alpha)]])
    expect(store.busy).toBe(true)
    store.place([rec(alpha, 50, 50), rec(beta, 450, 50)])
    // The snapshot is the card as it was, not as it is.
    expect(gesture?.snapshot.get(alpha)).toEqual(rec(alpha, 0, 0))

    gesture?.release()
    expect(store.busy).toBe(false)
  })

  it('refuses more cards than one write carries, with a message and no hold', () => {
    const store = new CanvasStore()
    const most = Array.from({ length: MAX_BATCH_BLOCK_IDS }, (_, i) => rec(`C${i}`, i * 300, 0))
    store.reconcile([...most, rec('LAST', 0, 300)])

    expect(beginGesture(store, store.order)).toBeNull()
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(
      t('canvas.moveTooMany', { max: MAX_BATCH_BLOCK_IDS }),
      { id: 'canvas-too-many' },
    )
    expect(store.busy).toBe(false)

    // Exactly the cap is carried.
    const gesture = beginGesture(store, store.order.slice(0, MAX_BATCH_BLOCK_IDS))
    expect(gesture?.snapshot.size).toBe(MAX_BATCH_BLOCK_IDS)
    expect(toast.error).toHaveBeenCalledTimes(1)
  })
})

describe('cancelGesture', () => {
  it('puts the cards back where the gesture found them and sends nothing', () => {
    const { store, pageId, alpha, beta } = board()
    const gesture = beginGesture(store, [alpha, beta])
    if (gesture === null) throw new Error('refused')
    store.place(shifted(gesture.snapshot.values(), 50, 50))

    cancelGesture(store, gesture)

    expect(store.cards.get(alpha)).toEqual(rec(alpha, 0, 0))
    expect(store.cards.get(beta)).toEqual(rec(beta, 400, 0))
    expect(store.busy).toBe(false)
    expect(store.writeSeq).toBe(0)
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(undoStack(pageId)).toHaveLength(0)
  })
})

describe('commitGesture', () => {
  it('stores each moved card’s rect, an unplaced card’s first one included, as one undo step', async () => {
    const { store, pageId, alpha, beta, gamma } = board()
    const gesture = beginGesture(store, [alpha, beta, gamma])
    if (gesture === null) throw new Error('refused')
    store.place([rec(alpha, 200, 100), rec(gamma, 700, 20)])
    expect(storedRect(gamma)).toBeNull()

    await commitGesture(store, pageId, gesture, 'canvas.moveFailed')

    expect(storedRect(alpha)).toBe('[200,100,240,120]')
    expect(storedRect(beta)).toBe('[400,0,240,120]')
    expect(storedRect(gamma)).toBe('[700,20,240,120]')
    expect(store.writeSeq).toBe(1)
    expect(store.busy).toBe(false)
    // One entry holding both writes: one Ctrl+Z takes both back.
    expect(undoStack(pageId)).toHaveLength(1)
    expect(undoStack(pageId)[0]).toMatchObject({ name: 'moveBlock' })
    expect(undoStack(pageId)[0]?.refs).toHaveLength(2)
    await useUndoStore.getState().undo(pageId)
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(storedRect(gamma)).toBeNull()
  })

  it('keeps a gesture’s undo step apart from the one before it', async () => {
    const { store, pageId, alpha } = board()
    for (const x of [100, 200]) {
      const gesture = beginGesture(store, [alpha])
      if (gesture === null) throw new Error('refused')
      store.place([rec(alpha, x, 0)])
      await commitGesture(store, pageId, gesture, 'canvas.moveFailed')
    }

    expect(undoStack(pageId)).toHaveLength(2)
    await useUndoStore.getState().undo(pageId)
    expect(storedRect(alpha)).toBe('[100,0,240,120]')
  })

  it('sends nothing for a gesture that left every card where it was', async () => {
    const { store, pageId, alpha } = board()
    const gesture = beginGesture(store, [alpha])
    if (gesture === null) throw new Error('refused')
    store.place([rec(alpha, 50, 0)])
    store.place([rec(alpha, 0, 0)])

    expect(await commitGesture(store, pageId, gesture, 'canvas.moveFailed')).toBe(false)

    expect(store.writeSeq).toBe(0)
    expect(store.busy).toBe(false)
    expect(undoStack(pageId)).toHaveLength(0)
    // An empty write is one the backend refuses.
    expect(toast.error).toHaveBeenCalledTimes(0)
  })

  it('puts the cards back and says why when the write is refused', async () => {
    const { store, pageId, alpha, beta } = board()
    withBackend((cmd) =>
      cmd === 'set_canvas_properties'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )
    const gesture = beginGesture(store, [alpha, beta])
    if (gesture === null) throw new Error('refused')
    store.place(shifted(gesture.snapshot.values(), 50, 50))

    await commitGesture(store, pageId, gesture, 'canvas.moveFailed')

    expect(store.cards.get(alpha)).toEqual(rec(alpha, 0, 0))
    expect(store.cards.get(beta)).toEqual(rec(beta, 400, 0))
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(t('canvas.moveFailed', { reason: 'disk full' }))
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(undoStack(pageId)).toHaveLength(0)
    expect(store.busy).toBe(false)
  })

  it('a refused write leaves a card that was moved again since where it is now', async () => {
    const { store, pageId, alpha, beta } = board()
    let refuse = (): void => {}
    withBackend((cmd) =>
      cmd === 'set_canvas_properties'
        ? new Promise((_, reject) => {
            refuse = () => reject({ kind: 'database', message: 'disk full' })
          })
        : undefined,
    )
    const gesture = beginGesture(store, [alpha, beta])
    if (gesture === null) throw new Error('refused')
    store.place(shifted(gesture.snapshot.values(), 50, 50))
    const committed = commitGesture(store, pageId, gesture, 'canvas.moveFailed')

    // While that write is out, the user moves Alpha on.
    store.place([rec(alpha, 300, 300)])
    refuse()
    await committed

    expect(store.cards.get(alpha)).toEqual(rec(alpha, 300, 300))
    expect(store.cards.get(beta)).toEqual(rec(beta, 400, 0))
  })
})
