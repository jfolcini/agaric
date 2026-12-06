/**
 * CanvasView's connectors (#7214): the side dots a card under the pointer or selected shows, the
 * drag from a dot onto another card as one write and one undo step, the drops and cancels that
 * write nothing (a click on a dot and a drop on empty canvas add a card instead:
 * `CanvasView.quick-create.test.tsx`), the connector drawn between the cards and following them,
 * and the connectors not drawn because an end is not a card. Over the mock backend; the fixtures
 * size the viewport, so the board opens at 100 % and a screen pixel is a world pixel.
 * `e2e/canvas-connect.spec.ts` runs the same on the real backend, with real layout and pointer
 * capture.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { axe } from '@/__tests__/helpers/axe'
import {
  SCOPE,
  seedBlock,
  seedCanvas,
  setText,
  sizeCanvasViewport,
  withBackend,
} from '@/components/canvas/__tests__/canvas-fixtures'
import { CanvasView } from '@/components/canvas/CanvasView'
import type { PropertyRow } from '@/lib/bindings'
import { UNDO_GROUP_WINDOW_MS } from '@/lib/constants'
import { t } from '@/lib/i18n'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { getPageStore, PageBlockStoreProvider } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

interface Board {
  pageId: string
  alpha: string
  beta: string
  gamma: string
  container: HTMLElement
}

/** Alpha at (0, 0), Beta at (400, 0) and Gamma at (0, 300), each 240 × 120, drawn. */
async function openBoard(before: (ids: string[]) => void = () => {}): Promise<Board> {
  const { pageId, ids } = seedCanvas([
    ['Alpha', '[0,0,240,120]'],
    ['Beta', '[400,0,240,120]'],
    ['Gamma', '[0,300,240,120]'],
  ])
  before(ids)
  const { container } = render(
    <PageBlockStoreProvider pageId={pageId}>
      <CanvasView pageId={pageId} pageTitle="Board" />
    </PageBlockStoreProvider>,
  )
  await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(3))
  const [alpha = '', beta = '', gamma = ''] = ids
  return { pageId, alpha, beta, gamma, container }
}

const viewport = () => screen.getByTestId('canvas-viewport')

function card(text: string): HTMLElement {
  const el = screen.queryAllByTestId('canvas-card').find((c) => c.textContent === text)
  if (!el) throw new Error(`no card "${text}"`)
  return el
}

/** The viewport pixel that shows world point (`x`, `y`). */
function onScreen(x: number, y: number): { clientX: number; clientY: number } {
  const [tx = 0, ty = 0, k = 1] = [
    ...screen.getByTestId('canvas-world').style.transform.matchAll(/-?\d+(?:\.\d+)?/g),
  ].map(Number)
  return { clientX: x * k + tx, clientY: y * k + ty }
}

/** The ids of the cards showing dots, each once. */
const dotted = () => [
  ...new Set(screen.queryAllByTestId('canvas-connect-dot').map((el) => el.dataset['dotFor'])),
]

function dot(cardId: string, side: string): HTMLElement {
  const el = screen
    .queryAllByTestId('canvas-connect-dot')
    .find((d) => d.dataset['dotFor'] === cardId && d.dataset['side'] === side)
  if (!el) throw new Error(`no ${side} dot on ${cardId}`)
  return el
}

/** Every connector drawn, as `source>target:ends`. */
const drawn = () =>
  screen
    .queryAllByTestId('canvas-edge')
    .map((el) => `${el.dataset['edgeSource']}>${el.dataset['edgeTarget']}:${el.dataset['ends']}`)

/** The `canvas_edge_*` values the mock backend holds for a block, by key. */
function storedEdges(blockId: string): Record<string, string | null> {
  const rows = dispatch('get_batch_properties', { blockIds: [blockId] }) as Record<
    string,
    PropertyRow[]
  >
  return Object.fromEntries(
    (rows[blockId] ?? [])
      .filter((row) => row.key.startsWith('canvas_edge_'))
      .map((row) => [row.key, row.value_text]),
  )
}

const MOUSE = { pointerId: 1, pointerType: 'mouse', button: 0 }

/** Move the pointer with no button down to world point (`x`, `y`), over `el`. */
function hover(x: number, y: number, el: Element = viewport()): void {
  fireEvent.pointerMove(el, { ...MOUSE, buttons: 0, ...onScreen(x, y) })
}

/** Where a dot of a 240 × 120 card at (`cx`, `cy`) sits at 100 %: 20 px out from the side. */
const DOT_AT: Readonly<Record<string, readonly [number, number]>> = {
  top: [120, -20],
  right: [260, 60],
  bottom: [120, 140],
  left: [-20, 60],
}

/** Press the `side` dot of the card at (`cx`, `cy`), whose id is `id`. */
function pressDot(id: string, side: string, cx: number, cy: number): void {
  const [dx = 0, dy = 0] = DOT_AT[side] ?? []
  hover(cx + 120, cy + 60)
  fireEvent.pointerDown(dot(id, side), { ...MOUSE, buttons: 1, ...onScreen(cx + dx, cy + dy) })
}

function moveTo(x: number, y: number): void {
  fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, ...onScreen(x, y) })
}

function release(): void {
  fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0 })
}

/** Drag Alpha's right dot to world point (`x`, `y`) and let go. */
function connectFromAlpha({ alpha }: Board, x: number, y: number): void {
  pressDot(alpha, 'right', 0, 0)
  moveTo(x, y)
  release()
}

const undoStack = (pageId: string) => useUndoStore.getState().pages.get(pageId)?.undoStack ?? []

/** Let the answers given so far land. */
const landed = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

let restoreViewport = (): void => {}

beforeEach(() => {
  vi.clearAllMocks()
  restoreViewport = sizeCanvasViewport()
  seedBlocks()
  useResolveStore.setState({ cache: new Map(), version: 0 })
  useSpaceStore.setState({ currentSpaceId: SCOPE.space_id })
  useUndoStore.setState({ pages: new Map() })
  withBackend()
})

afterEach(() => restoreViewport())

describe('CanvasView connect dots', () => {
  it('shows a card’s four dots while the pointer is over it, and keeps them on the way to a dot', async () => {
    const { alpha } = await openBoard()
    expect(dotted()).toEqual([])

    hover(120, 60)
    expect(dotted()).toEqual([alpha])
    expect(screen.queryAllByTestId('canvas-connect-dot').map((el) => el.dataset['side'])).toEqual([
      'top',
      'right',
      'bottom',
      'left',
    ])
    // Off the card, short of its dot, and then on the dot: the dots stay.
    hover(250, 60)
    expect(dotted()).toEqual([alpha])
    hover(260, 60, dot(alpha, 'right'))
    expect(dotted()).toEqual([alpha])

    // Well away from the card, or out of the canvas, they go.
    hover(320, 60)
    expect(dotted()).toEqual([])
    hover(120, 60)
    fireEvent.pointerLeave(viewport(), MOUSE)
    expect(dotted()).toEqual([])
  })

  it('reaches as far on the screen at any zoom: 20 screen pixels off the card, the dots stay', async () => {
    // Too wide for the viewport: the board opens fitted, below 100 %.
    const { pageId, ids } = seedCanvas([
      ['Alpha', '[0,0,240,120]'],
      ['Beta', '[1500,0,240,120]'],
    ])
    const [alpha = ''] = ids
    render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" />
      </PageBlockStoreProvider>,
    )
    await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(2))
    const k = onScreen(1, 0).clientX - onScreen(0, 0).clientX
    expect(k).toBeLessThan(1)

    hover(120, 60)
    hover(240 + 20 / k, 60)
    expect(dotted()).toEqual([alpha])
    hover(240 + 48 / k, 60)
    expect(dotted()).toEqual([])
  })

  it('a pointer moving with its button down takes the dots to no card it passes over', async () => {
    await openBoard()

    // A marquee over Alpha and Beta, ending on Beta: two cards selected show no dots.
    fireEvent.pointerDown(viewport(), { ...MOUSE, buttons: 1, ...onScreen(-50, -50) })
    moveTo(520, 60)
    expect(dotted()).toEqual([])
    release()
  })

  it('a card coming within reach does not take the dots from empty canvas', async () => {
    await openBoard()
    hover(320, 200)
    hover(250, 60)
    expect(dotted()).toEqual([])
  })

  it('a single selected card shows its dots, outside its edges, beside a hovered one', async () => {
    const { alpha, beta, container } = await openBoard()
    fireEvent.pointerDown(card('Alpha'), { ...MOUSE, buttons: 1, ...onScreen(120, 60) })
    release()
    hover(520, 60)

    expect(dotted()).toEqual([alpha, beta])
    expect(dot(alpha, 'right').style.transform).toBe(
      'translate(-50%, -50%) scale(1) translate(20px, 0px)',
    )
    expect(dot(alpha, 'top').style.transform).toBe(
      'translate(-50%, -50%) scale(1) translate(0px, -20px)',
    )
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('CanvasView connect drag', () => {
  it('a drag from a dot onto another card previews the connector, then stores it as one write and one undo step', async () => {
    const board = await openBoard()
    const { pageId, alpha, beta } = board

    pressDot(alpha, 'right', 0, 0)
    moveTo(330, 200)
    // Over empty canvas a line runs from the dot, and no card is the target.
    const preview = screen.getByTestId('canvas-connect-preview')
    expect(preview.getAttribute('d')).toMatch(/^M240,60 C/)
    expect(screen.getByTestId('canvas-connect-target').hidden).toBe(true)
    moveTo(520, 60)
    // Over Beta it snaps to Beta's facing side, and marks Beta.
    expect(preview.getAttribute('d')?.endsWith(' 388,60')).toBe(true)
    const mark = screen.getByTestId('canvas-connect-target')
    expect(mark.hidden).toBe(false)
    expect(mark.style.transform).toBe('translate(400px, 0px)')
    await landed()
    // Nothing is sent while the button is down.
    expect(storedEdges(alpha)).toEqual({})
    release()

    expect(drawn()).toEqual([`${alpha}>${beta}:end`])
    await waitFor(() => expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{}' }))
    expect(storedEdges(beta)).toEqual({})
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(1))
    await act(async () => {
      await useUndoStore.getState().undo(pageId)
      // What the app's undo path does after an undo (`refreshAfterUndoRedo`).
      await getPageStore(pageId)?.getState().load()
    })
    expect(storedEdges(alpha)).toEqual({})
    expect(drawn()).toEqual([])
  })

  it('a drop onto a card the source already runs to selects that connector and writes nothing, and the way back is a connector of its own', async () => {
    // Alpha already runs to Beta, styled: a drop must not put a default one in its place.
    const board = await openBoard(([a = '', b = '']) =>
      setText(a, `canvas_edge_${b}`, '{"line":"dashed"}'),
    )
    const { pageId, alpha, beta } = board

    connectFromAlpha(board, 500, 100)
    await landed()
    expect(undoStack(pageId)).toHaveLength(0)
    expect(drawn()).toEqual([`${alpha}>${beta}:end`])
    expect(screen.getByTestId('canvas-edge').dataset['line']).toBe('dashed')
    expect(screen.getByTestId('canvas-edge').hasAttribute('data-selected')).toBe(true)
    expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{"line":"dashed"}' })

    pressDot(beta, 'left', 400, 0)
    moveTo(120, 60)
    release()
    expect(drawn()).toEqual([`${alpha}>${beta}:end`, `${beta}>${alpha}:end`])
    await waitFor(() => expect(storedEdges(beta)).toEqual({ [`canvas_edge_${alpha}`]: '{}' }))
    expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{"line":"dashed"}' })
  })

  it('a drop on the source writes nothing', async () => {
    const board = await openBoard()
    const { pageId, alpha } = board
    fireEvent.pointerDown(card('Alpha'), { ...MOUSE, buttons: 1, ...onScreen(120, 60) })
    release()

    connectFromAlpha(board, 100, 60)

    expect(screen.getByTestId('canvas-connect-preview').closest('[hidden]')).not.toBeNull()
    expect(drawn()).toEqual([])
    expect(card('Alpha').hasAttribute('data-selected')).toBe(true)
    await landed()
    expect(storedEdges(alpha)).toEqual({})
    expect(undoStack(pageId)).toHaveLength(0)
  })

  it('Esc, a cancelled pointer or a lost capture mid-drag hides the preview and sends nothing', async () => {
    const { pageId, alpha } = await openBoard()

    for (const cancel of [
      () => fireEvent.keyDown(viewport(), { key: 'Escape' }),
      () => fireEvent.pointerCancel(viewport(), MOUSE),
      () => fireEvent.lostPointerCapture(viewport(), MOUSE),
    ]) {
      pressDot(alpha, 'right', 0, 0)
      moveTo(520, 60)
      expect(screen.getByTestId('canvas-connect-target').hidden).toBe(false)
      cancel()
      expect(screen.getByTestId('canvas-connect-preview').closest('[hidden]')).not.toBeNull()
      moveTo(500, 80)
      release()
    }
    expect(drawn()).toEqual([])
    await landed()
    expect(storedEdges(alpha)).toEqual({})
    expect(undoStack(pageId)).toHaveLength(0)
  })

  it('a refused write takes the connector away and says why', async () => {
    const board = await openBoard()
    const { pageId, alpha, beta } = board
    withBackend((cmd) =>
      cmd === 'set_canvas_properties'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )

    connectFromAlpha(board, 520, 60)
    expect(drawn()).toEqual([`${alpha}>${beta}:end`])

    await waitFor(() => expect(drawn()).toEqual([]))
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(t('canvas.connectFailed', { reason: 'disk full' }))
    expect(storedEdges(alpha)).toEqual({})
    expect(undoStack(pageId)).toHaveLength(0)
  })
})

describe('CanvasView connectors', () => {
  it('a connector follows its card while it is dragged, before the button comes up', async () => {
    const board = await openBoard()
    const { pageId } = board
    connectFromAlpha(board, 520, 60)
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(1))
    const heads = () =>
      screen.getByTestId('canvas-edge').querySelector('[data-part="heads"]')?.getAttribute('d')
    expect(heads()).toMatch(/^M400,60 /)

    fireEvent.pointerDown(card('Beta'), { ...MOUSE, buttons: 1, ...onScreen(520, 60) })
    moveTo(520, 160)

    expect(heads()).toMatch(/^M400,160 /)
    release()
  })

  it('draws only the connectors whose ends are both cards of the canvas', async () => {
    const { alpha, beta } = await openBoard(([a = '', b = '', g = '']) => {
      const nested = seedBlock(b, 'Nested under Beta')
      const elsewhere = seedBlock(SCOPE.space_id, 'On another page')
      // A target nested under a card, one on another page, and the source itself.
      for (const target of [nested, elsewhere, a]) setText(a, `canvas_edge_${target}`, '{}')
      setText(a, `canvas_edge_${b}`, '{"ends":"both","line":"dotted"}')
      setText(b, `canvas_edge_${g}`, 'not json')
    })

    expect(drawn()).toEqual([`${alpha}>${beta}:both`])
    expect(screen.getByTestId('canvas-edge').dataset['line']).toBe('dotted')
  })

  it('a deleted target hides its connector, writes nothing to the source, and an undo brings both back', async () => {
    const board = await openBoard()
    const { pageId, alpha, beta, container } = board
    connectFromAlpha(board, 520, 60)
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(1))
    expect(await axe(container)).toHaveNoViolations()

    // Later than the undo group's window, so the delete is an undo step of its own.
    const later = Date.now() + UNDO_GROUP_WINDOW_MS + 1
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later)
    try {
      await act(async () => {
        await getPageStore(pageId)?.getState().removeMany([beta])
      })
    } finally {
      clock.mockRestore()
    }
    expect(drawn()).toEqual([])
    expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{}' })

    expect(undoStack(pageId)).toHaveLength(2)
    await act(async () => {
      await useUndoStore.getState().undo(pageId)
      // What the app's undo path does after an undo (`refreshAfterUndoRedo`).
      await getPageStore(pageId)?.getState().load()
    })
    await waitFor(() => expect(drawn()).toEqual([`${alpha}>${beta}:end`]))
    expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{}' })
  })
})
