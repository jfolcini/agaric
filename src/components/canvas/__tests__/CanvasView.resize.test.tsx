/**
 * CanvasView's resize (#7214): the handles a single selected card shows, a handle drag and
 * Alt+Shift+Arrow as one write and one undo step, and the card back at its size when the gesture
 * is cancelled or its write refused. Over the mock backend; the fixtures size the viewport, so a
 * small board opens at 100 % and a screen pixel is a world pixel. The test DOM measures no text,
 * so the text floor is `sessions.test.ts`'s and `e2e/canvas-resize.spec.ts`'s.
 * `e2e/canvas-resize.spec.ts` runs the same on the real backend.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { axe } from '@/__tests__/helpers/axe'
import {
  SCOPE,
  seedCanvas,
  sizeCanvasViewport,
  storedRect,
  withBackend,
} from '@/components/canvas/__tests__/canvas-fixtures'
import { CanvasView } from '@/components/canvas/CanvasView'
import { MIN_CARD } from '@/components/canvas/engine/sessions'
import { t } from '@/lib/i18n'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { PageBlockStoreProvider } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

/** The board's cards, each its text and `canvas_rect`; by default Alpha and Beta, side by side. */
async function openBoard(
  cards: ReadonlyArray<readonly [string, string]> = [
    ['Alpha', '[0,0,240,120]'],
    ['Beta', '[400,0,240,120]'],
  ],
): Promise<{ pageId: string; ids: string[]; container: HTMLElement }> {
  const { pageId, ids } = seedCanvas(cards)
  const { container } = render(
    <PageBlockStoreProvider pageId={pageId}>
      <CanvasView pageId={pageId} pageTitle="Board" />
    </PageBlockStoreProvider>,
  )
  await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(cards.length))
  return { pageId, ids, container }
}

const viewport = () => screen.getByTestId('canvas-viewport')
const numbers = (text: string) => [...text.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number)

function card(text: string): HTMLElement {
  const el = screen.queryAllByTestId('canvas-card').find((c) => c.textContent === text)
  if (!el) throw new Error(`no card "${text}"`)
  return el
}

/** Where a card is drawn and how large, in world pixels. */
function box(text: string): [x: number, y: number, w: number, h: number] {
  const el = card(text)
  const [x = Number.NaN, y = Number.NaN] = numbers(el.style.transform)
  return [x, y, Number.parseFloat(el.style.width), Number.parseFloat(el.style.minHeight)]
}

const handleNames = () =>
  screen.queryAllByTestId('canvas-resize-handle').map((el) => el.dataset['handle'])

function handle(name: string): HTMLElement {
  const el = screen
    .queryAllByTestId('canvas-resize-handle')
    .find((h) => h.dataset['handle'] === name)
  if (!el) throw new Error(`no handle "${name}"`)
  return el
}

const MOUSE = { pointerId: 1, pointerType: 'mouse', button: 0 }
const START = { clientX: 300, clientY: 200 }

function press(el: Element, init: object = {}): void {
  fireEvent.pointerDown(el, { ...MOUSE, buttons: 1, ...START, ...init })
}

function moveBy(dx: number, dy: number): void {
  fireEvent.pointerMove(viewport(), {
    ...MOUSE,
    buttons: 1,
    clientX: START.clientX + dx,
    clientY: START.clientY + dy,
  })
}

function release(): void {
  fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0 })
}

const click = (el: Element, init: object = {}): void => {
  press(el, init)
  release()
}

/** Press `key` with Alt and Shift held, `times` key-downs and then one key-up. */
function resizeKey(key: string, times = 1): void {
  for (let i = 0; i < times; i++) {
    fireEvent.keyDown(viewport(), { key, altKey: true, shiftKey: true, repeat: i > 0 })
  }
  fireEvent.keyUp(viewport(), { key, altKey: true, shiftKey: true })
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

describe('CanvasView resize handles', () => {
  it('a single selected card shows eight handles over its box, and a multi-selection none', async () => {
    const { container } = await openBoard()
    expect(handleNames()).toEqual([])

    click(card('Beta'))
    expect(handleNames()).toEqual(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'])
    const layer = screen.getByTestId('canvas-handles')
    expect(numbers(layer.style.transform)).toEqual([400, 0])
    expect([layer.style.width, layer.style.height]).toEqual(['240px', '120px'])
    expect(handle('se').style.transform).toBe('translate(-50%, -50%) scale(1)')
    expect(await axe(container)).toHaveNoViolations()

    click(card('Alpha'), { shiftKey: true })
    expect(handleNames()).toEqual([])
    fireEvent.keyDown(viewport(), { key: 'Escape' })
    expect(handleNames()).toEqual([])
  })

  it('a handle press that barely travels resizes nothing and keeps the selection', async () => {
    const { pageId, ids } = await openBoard()
    click(card('Alpha'))

    press(handle('se'))
    moveBy(3, 2)
    release()

    expect(box('Alpha')).toEqual([0, 0, 240, 120])
    expect(handleNames()).toHaveLength(8)
    await landed()
    expect(storedRect(ids[0] ?? '')).toBe('[0,0,240,120]')
    expect(undoStack(pageId)).toHaveLength(0)
  })
})

describe('CanvasView handle drag', () => {
  it('a corner drag resizes the card on the grid, starts no move or marquee, and is one write and one undo step', async () => {
    const { pageId, ids } = await openBoard()
    const [alpha = '', beta = ''] = ids
    click(card('Alpha'))

    press(handle('se'))
    moveBy(103, 58)
    expect(box('Alpha')).toEqual([0, 0, 340, 180])
    expect(screen.getByTestId('canvas-marquee').hidden).toBe(true)
    await landed()
    // Nothing is sent while the button is down.
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    release()

    await waitFor(() => expect(storedRect(alpha)).toBe('[0,0,340,180]'))
    expect(storedRect(beta)).toBe('[400,0,240,120]')
    expect(box('Beta')).toEqual([400, 0, 240, 120])
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(1))
    await act(async () => {
      await useUndoStore.getState().undo(pageId)
    })
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
  })

  it('a drag of the top-left handle holds the bottom-right corner', async () => {
    const { ids } = await openBoard()
    click(card('Alpha'))

    press(handle('nw'))
    moveBy(23, 17)
    release()

    expect(box('Alpha')).toEqual([20, 20, 220, 100])
    await waitFor(() => expect(storedRect(ids[0] ?? '')).toBe('[20,20,220,100]'))
  })

  it('stops at the minimum size', async () => {
    const { ids } = await openBoard()
    click(card('Alpha'))

    press(handle('se'))
    moveBy(-500, -500)
    release()

    expect(box('Alpha')).toEqual([0, 0, MIN_CARD.w, MIN_CARD.h])
    await waitFor(() => expect(storedRect(ids[0] ?? '')).toBe(`[0,0,${MIN_CARD.w},${MIN_CARD.h}]`))
  })

  it('at a zoom that is not 100 %, a handle keeps its screen size and a drag resizes by world pixels', async () => {
    // Too wide for the viewport: the board opens fitted, below 100 %.
    const { ids } = await openBoard([
      ['Alpha', '[0,0,240,120]'],
      ['Beta', '[1500,0,240,120]'],
    ])
    const [, , k = 1] = numbers(screen.getByTestId('canvas-world').style.transform)
    expect(k).toBeLessThan(1)
    click(card('Alpha'))
    expect(handle('e').style.transform).toBe(`translate(-50%, -50%) scale(${1 / k})`)

    press(handle('e'))
    moveBy(100 * k, 0)
    release()

    await waitFor(() => expect(storedRect(ids[0] ?? '')).toBe('[0,0,340,120]'))
  })

  it('Esc, a cancelled pointer or a lost capture mid-drag puts the size back and sends nothing', async () => {
    const { pageId, ids } = await openBoard()
    click(card('Alpha'))

    for (const cancel of [
      () => fireEvent.keyDown(viewport(), { key: 'Escape' }),
      () => fireEvent.pointerCancel(viewport(), MOUSE),
      () => fireEvent.lostPointerCapture(viewport(), MOUSE),
    ]) {
      press(handle('se'))
      moveBy(103, 58)
      expect(box('Alpha')).toEqual([0, 0, 340, 180])
      cancel()
      expect(box('Alpha')).toEqual([0, 0, 240, 120])
      moveBy(300, 300)
      release()
      expect(box('Alpha')).toEqual([0, 0, 240, 120])
    }
    // Esc ended the resize; it did not also clear the selection.
    expect(handleNames()).toHaveLength(8)
    await landed()
    expect(storedRect(ids[0] ?? '')).toBe('[0,0,240,120]')
    expect(undoStack(pageId)).toHaveLength(0)
  })

  it('a refused write snaps the card back and says why', async () => {
    const { pageId, ids } = await openBoard()
    withBackend((cmd) =>
      cmd === 'set_canvas_properties'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )
    click(card('Alpha'))

    press(handle('se'))
    moveBy(103, 58)
    release()
    expect(box('Alpha')).toEqual([0, 0, 340, 180])

    await waitFor(() => expect(box('Alpha')).toEqual([0, 0, 240, 120]))
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(t('canvas.resizeFailed', { reason: 'disk full' }))
    expect(storedRect(ids[0] ?? '')).toBe('[0,0,240,120]')
    expect(undoStack(pageId)).toHaveLength(0)
  })
})

describe('CanvasView Alt+Shift+Arrow', () => {
  it('Right and Down grow the card a grid step, a held key as one write and one undo step', async () => {
    const { pageId, ids } = await openBoard()
    const [alpha = ''] = ids
    click(card('Alpha'))

    fireEvent.keyDown(viewport(), { key: 'ArrowRight', altKey: true, shiftKey: true })
    expect(box('Alpha')).toEqual([0, 0, 250, 120])
    await landed()
    // The key is still down: nothing is sent yet.
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    fireEvent.keyUp(viewport(), { key: 'ArrowRight', altKey: true, shiftKey: true })
    await waitFor(() => expect(storedRect(alpha)).toBe('[0,0,250,120]'))

    resizeKey('ArrowDown', 3)
    expect(box('Alpha')).toEqual([0, 0, 250, 150])
    await waitFor(() => expect(storedRect(alpha)).toBe('[0,0,250,150]'))
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(2))
    await act(async () => {
      await useUndoStore.getState().undo(pageId)
    })
    expect(storedRect(alpha)).toBe('[0,0,250,120]')
  })

  it('Left and Up shrink the card, stopping at the minimum', async () => {
    const { ids } = await openBoard()
    click(card('Alpha'))

    resizeKey('ArrowLeft')
    expect(box('Alpha')).toEqual([0, 0, 230, 120])
    resizeKey('ArrowLeft', 30)
    resizeKey('ArrowUp', 30)

    expect(box('Alpha')).toEqual([0, 0, MIN_CARD.w, MIN_CARD.h])
    await waitFor(() => expect(storedRect(ids[0] ?? '')).toBe(`[0,0,${MIN_CARD.w},${MIN_CARD.h}]`))
  })

  it('Esc while the key is down puts the size back and sends nothing', async () => {
    const { pageId, ids } = await openBoard()
    click(card('Alpha'))
    fireEvent.keyDown(viewport(), { key: 'ArrowRight', altKey: true, shiftKey: true })
    expect(box('Alpha')).toEqual([0, 0, 250, 120])

    fireEvent.keyDown(viewport(), { key: 'Escape' })
    fireEvent.keyUp(viewport(), { key: 'ArrowRight', altKey: true, shiftKey: true })

    expect(box('Alpha')).toEqual([0, 0, 240, 120])
    await landed()
    expect(storedRect(ids[0] ?? '')).toBe('[0,0,240,120]')
    expect(undoStack(pageId)).toHaveLength(0)
  })

  it('with two cards selected, the keys resize nothing and are not the canvas’s', async () => {
    await openBoard()
    const app = vi.fn()
    window.addEventListener('keydown', app)
    try {
      click(card('Alpha'))
      click(card('Beta'), { shiftKey: true })
      resizeKey('ArrowRight')

      expect(box('Alpha')).toEqual([0, 0, 240, 120])
      expect(box('Beta')).toEqual([400, 0, 240, 120])
      expect(app).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('keydown', app)
    }
  })
})
