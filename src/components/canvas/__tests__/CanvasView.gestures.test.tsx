/**
 * CanvasView's gestures: selecting cards by click, marquee and key; moving them by drag
 * and arrow key as one write and one undo step, or back where they were when the gesture is
 * cancelled or its write refused; deleting them; and the rule that keeps a read of the cards'
 * properties from undoing a move. Over the mock backend; the fixtures size the viewport, so the
 * board opens at 100 % and a screen pixel is a world pixel. `e2e/canvas-move.spec.ts` runs the
 * same on the real backend, with real pointer capture and focus.
 */

import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { useBlockResolve } from '@/components/block-tree/use-block-resolve'
import {
  SCOPE,
  seedBlock,
  seedCanvas,
  setText,
  sizeCanvasViewport,
  storedRect,
  withBackend,
} from '@/components/canvas/__tests__/canvas-fixtures'
import { CanvasView } from '@/components/canvas/CanvasView'
import { t } from '@/lib/i18n'
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { getPageStore, PageBlockStoreProvider } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

/** A batch cap lower than the backend's, for the test that must draw one card past it. */
const lowCap = vi.hoisted(() => ({ value: null as number | null }))
vi.mock('@/lib/ipc-helpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ipc-helpers')>()
  return {
    ...actual,
    get MAX_BATCH_BLOCK_IDS() {
      return lowCap.value ?? actual.MAX_BATCH_BLOCK_IDS
    },
  }
})

interface Board {
  pageId: string
  alpha: string
  beta: string
  gamma: string
}

/** Alpha at (0, 0), Beta at (400, 0) and Gamma at (0, 300), drawn. */
async function openBoard(): Promise<Board & { container: HTMLElement }> {
  const { pageId, ids } = seedCanvas([
    ['Alpha', '[0,0,240,120]'],
    ['Beta', '[400,0,240,120]'],
    ['Gamma', '[0,300,240,120]'],
  ])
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
const cardEls = () => screen.queryAllByTestId('canvas-card')

function card(text: string): HTMLElement {
  const el = cardEls().find((c) => c.textContent === text)
  if (!el) throw new Error(`no card "${text}"`)
  return el
}

/** Where each card is drawn, in world pixels, by its text. */
function places(): Record<string, [x: number, y: number]> {
  return Object.fromEntries(
    cardEls().map((el) => {
      const [x = Number.NaN, y = Number.NaN] = [
        ...el.style.transform.matchAll(/-?\d+(?:\.\d+)?/g),
      ].map(Number)
      return [el.textContent, [x, y]]
    }),
  )
}

const selected = () =>
  cardEls()
    .filter((el) => el.hasAttribute('data-selected'))
    .map((el) => el.textContent)

/** The viewport pixel that shows world point (`x`, `y`). */
function onScreen(x: number, y: number): { clientX: number; clientY: number } {
  const [tx = 0, ty = 0, k = 1] = [
    ...screen.getByTestId('canvas-world').style.transform.matchAll(/-?\d+(?:\.\d+)?/g),
  ].map(Number)
  return { clientX: x * k + tx, clientY: y * k + ty }
}

const MOUSE = { pointerId: 1, pointerType: 'mouse', button: 0 }
const START = { clientX: 300, clientY: 200 }

function press(el: Element, init: object = {}): void {
  fireEvent.pointerDown(el, { ...MOUSE, buttons: 1, ...START, ...init })
}

/** Move the pressed pointer to (`dx`, `dy`) from where it went down. */
function moveBy(dx: number, dy: number, init: object = {}): void {
  fireEvent.pointerMove(viewport(), {
    ...MOUSE,
    buttons: 1,
    clientX: START.clientX + dx,
    clientY: START.clientY + dy,
    ...init,
  })
}

function release(init: object = {}): void {
  fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0, ...init })
}

function drag(el: Element, dx: number, dy: number, init: object = {}): void {
  press(el, init)
  moveBy(dx, dy, init)
  release(init)
}

const click = (el: Element, init: object = {}): void => {
  press(el, init)
  release(init)
}

const undoStack = (pageId: string) => useUndoStore.getState().pages.get(pageId)?.undoStack ?? []

/** Let the answers given so far land. */
const landed = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

/** Whether the block is still on its page: the backend answers not-found for one in the Trash. */
function isLive(id: string): boolean {
  try {
    dispatch('get_block', { blockId: id })
    return true
  } catch {
    return false
  }
}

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

afterEach(() => {
  restoreViewport()
  lowCap.value = null
})

describe('CanvasView selection', () => {
  it('a click selects a card, a Shift or Ctrl click toggles one, and a click on empty canvas clears', async () => {
    const { container } = await openBoard()
    expect(screen.getByTestId('canvas-world').style.transform).toMatch(/scale\(1\)$/)

    click(card('Alpha'))
    expect(selected()).toEqual(['Alpha'])
    expect(await axe(container)).toHaveNoViolations()

    click(card('Beta'))
    expect(selected()).toEqual(['Beta'])

    click(card('Gamma'), { shiftKey: true })
    expect(selected()).toEqual(['Beta', 'Gamma'])
    click(card('Alpha'), { ctrlKey: true })
    expect(selected()).toEqual(['Alpha', 'Beta', 'Gamma'])
    click(card('Beta'), { metaKey: true })
    expect(selected()).toEqual(['Alpha', 'Gamma'])

    // A modified click on empty canvas is a marquee that never began: it keeps the selection.
    click(viewport(), { shiftKey: true })
    expect(selected()).toEqual(['Alpha', 'Gamma'])
    click(viewport())
    expect(selected()).toEqual([])
  })

  it('a press that barely travels is a click: it selects the card and moves nothing', async () => {
    const { pageId, alpha } = await openBoard()

    drag(card('Alpha'), 3, 2)

    expect(selected()).toEqual(['Alpha'])
    expect(places()['Alpha']).toEqual([0, 0])
    await landed()
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(undoStack(pageId)).toHaveLength(0)
  })

  it('a drag on empty canvas draws a marquee that selects every card it touches', async () => {
    await openBoard()
    const marquee = screen.getByTestId('canvas-marquee')
    expect(marquee.hidden).toBe(true)

    // From above and left of Alpha to inside Beta: Gamma, below, is not touched.
    press(viewport(), onScreen(-50, -50))
    fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, ...onScreen(100, 60) })
    expect(selected()).toEqual(['Alpha'])
    expect(marquee.hidden).toBe(false)
    expect([marquee.style.width, marquee.style.height]).toEqual(['150px', '110px'])
    fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, ...onScreen(410, 60) })
    expect(selected()).toEqual(['Alpha', 'Beta'])
    // Drawn back over Alpha alone, it lets Beta go.
    fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, ...onScreen(390, 60) })
    expect(selected()).toEqual(['Alpha'])
    release()

    expect(marquee.hidden).toBe(true)
    expect(selected()).toEqual(['Alpha'])
  })

  it('a marquee with Shift held adds to the selection, and one without replaces it', async () => {
    await openBoard()
    click(card('Gamma'))

    press(viewport(), { ...onScreen(700, -50), shiftKey: true })
    fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, ...onScreen(600, 60) })
    release()
    expect(selected()).toEqual(['Beta', 'Gamma'])

    press(viewport(), onScreen(-50, -50))
    fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, ...onScreen(10, 10) })
    release()
    expect(selected()).toEqual(['Alpha'])
  })

  it('Esc mid-marquee restores the selection the marquee began with', async () => {
    await openBoard()
    click(card('Gamma'))
    press(viewport(), onScreen(-50, -50))
    fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, ...onScreen(410, 60) })
    expect(selected()).toEqual(['Alpha', 'Beta'])

    fireEvent.keyDown(viewport(), { key: 'Escape' })

    expect(selected()).toEqual(['Gamma'])
    expect(screen.getByTestId('canvas-marquee').hidden).toBe(true)
    // The button comes up after the cancel: neither a click nor a marquee.
    fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, ...onScreen(10, 10) })
    release()
    expect(selected()).toEqual(['Gamma'])
  })

  it('Ctrl+A selects every card and Esc clears, and neither key reaches the app’s listeners', async () => {
    await openBoard()
    const app = vi.fn()
    window.addEventListener('keydown', app)
    try {
      fireEvent.keyDown(viewport(), { key: 'a', ctrlKey: true })
      expect(selected()).toEqual(['Alpha', 'Beta', 'Gamma'])
      fireEvent.keyDown(viewport(), { key: 'Escape' })
      expect(selected()).toEqual([])
      expect(app).toHaveBeenCalledTimes(0)

      // With nothing to clear, Esc is the app's.
      fireEvent.keyDown(viewport(), { key: 'Escape' })
      expect(app).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('keydown', app)
    }
  })
})

describe('CanvasView move', () => {
  it('a dragged card becomes the selection, follows the pointer on the grid, and is stored on release', async () => {
    const { pageId, alpha, beta } = await openBoard()
    click(card('Beta'))

    press(card('Alpha'))
    moveBy(203, 96)
    expect(selected()).toEqual(['Alpha'])
    expect(places()['Alpha']).toEqual([200, 100])
    moveBy(58, -12)
    expect(places()['Alpha']).toEqual([60, -10])
    await landed()
    // Nothing is sent while the button is down.
    expect(storedRect(alpha)).toBe('[0,0,240,120]')

    release()

    await waitFor(() => expect(storedRect(alpha)).toBe('[60,-10,240,120]'))
    expect(storedRect(beta)).toBe('[400,0,240,120]')
    expect(places()).toEqual({ Alpha: [60, -10], Beta: [400, 0], Gamma: [0, 300] })
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(1))
    expect(undoStack(pageId)[0]?.refs).toHaveLength(1)
  })

  it('dragging one of the selected cards moves them all, each keeping its offset', async () => {
    const { pageId, alpha, beta, gamma } = await openBoard()
    click(card('Alpha'))
    click(card('Beta'), { shiftKey: true })

    drag(card('Beta'), 47, 152)

    expect(selected()).toEqual(['Alpha', 'Beta'])
    expect(places()).toEqual({ Alpha: [50, 150], Beta: [450, 150], Gamma: [0, 300] })
    await waitFor(() => expect(storedRect(beta)).toBe('[450,150,240,120]'))
    expect(storedRect(alpha)).toBe('[50,150,240,120]')
    expect(storedRect(gamma)).toBe('[0,300,240,120]')
    // Two cards, one undo step.
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(1))
    expect(undoStack(pageId)[0]?.refs).toHaveLength(2)
    await act(async () => {
      await useUndoStore.getState().undo(pageId)
    })
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(storedRect(beta)).toBe('[400,0,240,120]')
  })

  it('an unplaced card that is moved gets its first rect', async () => {
    const { pageId, ids } = seedCanvas([['Alpha', '[0,0,240,120]'], ['Loose']])
    const loose = ids[1] ?? ''
    render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" />
      </PageBlockStoreProvider>,
    )
    await waitFor(() => expect(cardEls()).toHaveLength(2))
    // Unplaced, it waits a gap right of Alpha.
    expect(places()['Loose']).toEqual([280, 0])
    expect(storedRect(loose)).toBeNull()

    drag(card('Loose'), 20, 200)

    await waitFor(() => expect(storedRect(loose)).toBe('[300,200,240,120]'))
  })

  it('Esc mid-drag puts the cards back and sends nothing, whatever the pointer does next', async () => {
    const { pageId, alpha } = await openBoard()
    press(card('Alpha'))
    moveBy(200, 100)
    expect(places()['Alpha']).toEqual([200, 100])

    fireEvent.keyDown(viewport(), { key: 'Escape' })
    expect(places()['Alpha']).toEqual([0, 0])
    moveBy(300, 300)
    release()

    expect(places()['Alpha']).toEqual([0, 0])
    await landed()
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(undoStack(pageId)).toHaveLength(0)
  })

  it('a button released where the canvas did not hear it starts no drag when the pointer returns', async () => {
    const { pageId, alpha } = await openBoard()
    press(card('Alpha'))

    // The pointer comes back over the canvas with no button down.
    moveBy(200, 100, { buttons: 0 })
    moveBy(300, 300, { buttons: 0 })

    expect(places()['Alpha']).toEqual([0, 0])
    expect(selected()).toEqual([])
    // The press is forgotten: a release that follows is not its click.
    release()
    expect(selected()).toEqual([])
    await landed()
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(undoStack(pageId)).toHaveLength(0)
  })

  it.each([
    ['a cancelled pointer', () => fireEvent.pointerCancel(viewport(), MOUSE)],
    ['a lost capture', () => fireEvent.lostPointerCapture(viewport(), MOUSE)],
  ])('%s mid-drag puts the cards back and sends nothing', async (_, interrupt) => {
    const { pageId, alpha } = await openBoard()
    press(card('Alpha'))
    moveBy(200, 100)
    expect(places()['Alpha']).toEqual([200, 100])

    interrupt()

    expect(places()['Alpha']).toEqual([0, 0])
    await landed()
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(undoStack(pageId)).toHaveLength(0)
  })

  it('the camera’s buttons do not move a card: the middle button, and the left with Space held', async () => {
    await openBoard()

    drag(card('Alpha'), 200, 100, { button: 1, buttons: 4 })
    fireEvent.keyDown(viewport(), { key: ' ' })
    drag(card('Alpha'), 200, 100)
    expect(places()['Alpha']).toEqual([0, 0])
    expect(selected()).toEqual([])

    fireEvent.keyUp(viewport(), { key: ' ' })
    drag(card('Alpha'), 200, 100)
    expect(places()['Alpha']).toEqual([200, 100])
  })

  it('the middle button drags the camera, and the left on empty canvas does not', async () => {
    await openBoard()
    const [from, to] = [onScreen(-100, -100), onScreen(100, 0)]

    for (const button of [0, 1]) {
      fireEvent.mouseDown(viewport(), { button, view: window, ...from })
      fireEvent.mouseMove(window, { view: window, ...to })
      fireEvent.mouseUp(window, { button, view: window, ...to })
      // The world point the button went down on, which a pan keeps under the pointer.
      expect(onScreen(-100, -100), `button ${button}`).toEqual(button === 1 ? to : from)
    }
  })

  it('a refused write snaps the cards back and says why', async () => {
    const { pageId, alpha, beta } = await openBoard()
    withBackend((cmd) =>
      cmd === 'set_canvas_properties'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )
    click(card('Alpha'))
    click(card('Beta'), { shiftKey: true })

    drag(card('Alpha'), 200, 100)
    expect(places()).toEqual({ Alpha: [200, 100], Beta: [600, 100], Gamma: [0, 300] })

    await waitFor(() =>
      expect(places()).toEqual({ Alpha: [0, 0], Beta: [400, 0], Gamma: [0, 300] }),
    )
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(t('canvas.moveFailed', { reason: 'disk full' }))
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(storedRect(beta)).toBe('[400,0,240,120]')
    expect(undoStack(pageId)).toHaveLength(0)
  })
})

describe('CanvasView grid dots', () => {
  it('a dot sits on the world’s origin, and the dots are 20 world pixels apart, at a zoom that is not 100 %', async () => {
    // Too wide for the viewport: the board opens fitted, below 100 %.
    const { pageId } = seedCanvas([
      ['Alpha', '[0,0,240,120]'],
      ['Beta', '[1500,0,240,120]'],
    ])
    render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" />
      </PageBlockStoreProvider>,
    )
    await waitFor(() => expect(cardEls()).toHaveLength(2))
    const numbers = (text: string) => [...text.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number)
    const [tx = 0, ty = 0, k = 1] = numbers(screen.getByTestId('canvas-world').style.transform)
    const [left = 0, top = 0] = numbers(viewport().style.backgroundPosition)
    const [tile = 0] = numbers(viewport().style.backgroundSize)
    expect(k).toBeLessThan(1)

    expect(tile / k).toBeCloseTo(20, 3)
    // A dot is drawn at the centre of its tile: where the first one is, in world pixels.
    expect((left + tile / 2 - tx) / k).toBeCloseTo(0, 3)
    expect((top + tile / 2 - ty) / k).toBeCloseTo(0, 3)
  })
})

describe('CanvasView nudge', () => {
  it('an arrow key moves the selection 10 px, 50 with Shift, and stores it when the key comes up', async () => {
    const { pageId, alpha, gamma } = await openBoard()
    click(card('Alpha'))
    click(card('Gamma'), { shiftKey: true })

    fireEvent.keyDown(viewport(), { key: 'ArrowRight' })
    expect(places()).toEqual({ Alpha: [10, 0], Beta: [400, 0], Gamma: [10, 300] })
    await landed()
    // The key is still down: nothing is sent yet.
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    fireEvent.keyUp(viewport(), { key: 'ArrowRight' })
    await waitFor(() => expect(storedRect(alpha)).toBe('[10,0,240,120]'))
    expect(storedRect(gamma)).toBe('[10,300,240,120]')

    for (const [key, to] of [
      ['ArrowUp', [10, -50]],
      ['ArrowLeft', [-40, -50]],
      ['ArrowDown', [-40, 0]],
    ] as const) {
      fireEvent.keyDown(viewport(), { key, shiftKey: true })
      fireEvent.keyUp(viewport(), { key, shiftKey: true })
      expect(places()['Alpha']).toEqual(to)
    }
    await waitFor(() => expect(storedRect(alpha)).toBe('[-40,0,240,120]'))
    // Four presses, four undo steps.
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(4))
  })

  it('a held key is one write and one undo step', async () => {
    const { pageId, alpha } = await openBoard()
    click(card('Alpha'))

    for (let i = 0; i < 5; i++) fireEvent.keyDown(viewport(), { key: 'ArrowDown', repeat: i > 0 })
    expect(places()['Alpha']).toEqual([0, 50])
    fireEvent.keyUp(viewport(), { key: 'ArrowDown' })

    await waitFor(() => expect(storedRect(alpha)).toBe('[0,50,240,120]'))
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(1))
    await act(async () => {
      await useUndoStore.getState().undo(pageId)
    })
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
  })

  it('a nudge is stored when the canvas loses focus with the key still down', async () => {
    const { alpha } = await openBoard()
    click(card('Alpha'))
    fireEvent.keyDown(viewport(), { key: 'ArrowRight' })

    fireEvent.blur(viewport())

    await waitFor(() => expect(storedRect(alpha)).toBe('[10,0,240,120]'))
  })

  it('Esc while the key is down puts the cards back and sends nothing', async () => {
    const { pageId, alpha } = await openBoard()
    click(card('Alpha'))
    fireEvent.keyDown(viewport(), { key: 'ArrowRight' })
    fireEvent.keyDown(viewport(), { key: 'ArrowRight', repeat: true })
    expect(places()['Alpha']).toEqual([20, 0])

    fireEvent.keyDown(viewport(), { key: 'Escape' })
    fireEvent.keyUp(viewport(), { key: 'ArrowRight' })

    expect(places()['Alpha']).toEqual([0, 0])
    // Esc ended the nudge; it did not also clear the selection.
    expect(selected()).toEqual(['Alpha'])
    await landed()
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(undoStack(pageId)).toHaveLength(0)
  })

  it('a pointer that comes up or is cancelled while the key is down leaves the nudge to the key', async () => {
    const { alpha } = await openBoard()
    click(card('Alpha'))
    fireEvent.keyDown(viewport(), { key: 'ArrowRight' })

    // A press that began off the canvas comes up on it, and another pointer is cancelled.
    fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0 })
    fireEvent.pointerCancel(viewport(), MOUSE)
    expect(places()['Alpha']).toEqual([10, 0])
    await landed()
    expect(storedRect(alpha)).toBe('[0,0,240,120]')

    fireEvent.keyUp(viewport(), { key: 'ArrowRight' })
    await waitFor(() => expect(storedRect(alpha)).toBe('[10,0,240,120]'))
  })

  it('with no card selected, or with Ctrl held, an arrow key is not the canvas’s', async () => {
    await openBoard()
    const app = vi.fn()
    window.addEventListener('keydown', app)
    try {
      fireEvent.keyDown(viewport(), { key: 'ArrowRight' })
      click(card('Alpha'))
      fireEvent.keyDown(viewport(), { key: 'ArrowRight', ctrlKey: true })
      expect(places()['Alpha']).toEqual([0, 0])
      expect(app).toHaveBeenCalledTimes(2)

      fireEvent.keyDown(viewport(), { key: 'ArrowRight' })
      expect(places()['Alpha']).toEqual([10, 0])
      expect(app).toHaveBeenCalledTimes(2)
    } finally {
      window.removeEventListener('keydown', app)
    }
  })
})

describe('CanvasView move of more cards than one write carries', () => {
  it('refuses the move when it starts, with a message, and moves exactly the cap', async () => {
    // Every step costs time per drawn card, and 5,000 of them outlast the timeout under load.
    lowCap.value = 3
    const texts = Array.from({ length: MAX_BATCH_BLOCK_IDS + 1 }, (_, i) => `Card ${i}`)
    const { pageId, ids } = seedCanvas(texts.map((text): [string] => [text]))
    const first = ids[0] ?? ''
    render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" />
      </PageBlockStoreProvider>,
    )
    await waitFor(() => expect(cardEls()).toHaveLength(MAX_BATCH_BLOCK_IDS + 1))
    fireEvent.keyDown(viewport(), { key: 'a', ctrlKey: true })

    drag(card('Card 0'), 400, 400)
    fireEvent.keyDown(viewport(), { key: 'ArrowRight' })
    fireEvent.keyUp(viewport(), { key: 'ArrowRight' })

    // No card moved, so none snaps back.
    expect(places()['Card 0']).toEqual([0, 0])
    expect(toast.error).toHaveBeenCalledTimes(2)
    expect(toast.error).toHaveBeenLastCalledWith(
      t('canvas.moveTooMany', { max: MAX_BATCH_BLOCK_IDS }),
      { id: 'canvas-too-many' },
    )
    await landed()
    expect(storedRect(first)).toBeNull()
    expect(undoStack(pageId)).toHaveLength(0)

    // One card fewer is a move the backend takes whole.
    click(card(`Card ${MAX_BATCH_BLOCK_IDS}`), { ctrlKey: true })
    fireEvent.keyDown(viewport(), { key: 'ArrowRight' })
    fireEvent.keyUp(viewport(), { key: 'ArrowRight' })
    await waitFor(() => expect(storedRect(first)).toBe('[10,0,240,120]'))
    expect(toast.error).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(undoStack(pageId)[0]?.refs).toHaveLength(MAX_BATCH_BLOCK_IDS))
  })
})

describe('CanvasView delete', () => {
  it.each(['Delete', 'Backspace'])(
    '%s sends the selected cards to the Trash as one undo step',
    async (key) => {
      const { pageId, alpha, beta, gamma } = await openBoard()
      click(card('Alpha'))
      click(card('Gamma'), { shiftKey: true })

      fireEvent.keyDown(viewport(), { key })

      await waitFor(() => expect(cardEls().map((el) => el.textContent)).toEqual(['Beta']))
      expect(selected()).toEqual([])
      expect([alpha, beta, gamma].map(isLive)).toEqual([false, true, false])
      expect(undoStack(pageId)).toMatchObject([{ name: 'deleteBlock' }])
      await act(async () => {
        await useUndoStore.getState().undo(pageId)
      })
      expect([alpha, beta, gamma].map(isLive)).toEqual([true, true, true])
    },
  )

  it('of a card moved just before is a step of its own', async () => {
    const { pageId, alpha } = await openBoard()
    drag(card('Alpha'), 200, 100)
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(1))

    fireEvent.keyDown(viewport(), { key: 'Delete' })

    await waitFor(() => expect(isLive(alpha)).toBe(false))
    await waitFor(() =>
      expect(undoStack(pageId)).toMatchObject([{ name: 'deleteBlock' }, { name: 'moveBlock' }]),
    )
    await act(async () => {
      await useUndoStore.getState().undo(pageId)
    })
    expect(isLive(alpha)).toBe(true)
    expect(storedRect(alpha)).toBe('[200,100,240,120]')
  })

  it('says how many blocks under the cards went too, with an Undo that brings all back', async () => {
    const { pageId, alpha } = await openBoard()
    const child = seedBlock(alpha, 'Child')
    const grandchild = seedBlock(child, 'Grandchild')
    await act(async () => getPageStore(pageId)?.getState().load())
    click(card('Gamma'))
    fireEvent.keyDown(viewport(), { key: 'Delete' })
    await waitFor(() => expect(cardEls()).toHaveLength(2))
    // Nothing lay under Gamma.
    expect(toast.success).not.toHaveBeenCalled()

    click(cardEls()[0] as HTMLElement)
    fireEvent.keyDown(viewport(), { key: 'Delete' })

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    expect([alpha, child, grandchild].map(isLive)).toEqual([false, false, false])
    const [message, options] = vi.mocked(toast.success).mock.calls[0] ?? []
    expect(message).toBe(t('canvas.nestedDeleted', { count: 2 }))
    const undo = options?.action as unknown as { onClick: () => void }
    await act(async () => undo.onClick())
    await waitFor(() => expect([alpha, child, grandchild].map(isLive)).toEqual([true, true, true]))
    await waitFor(() => expect(cardEls()).toHaveLength(2))
  })

  it('a page nested under a deleted card is no longer offered by a warm `[[` picker', async () => {
    const { alpha } = await openBoard()
    dispatch('create_page_in_space', {
      parentId: alpha,
      content: 'Nested page',
      spaceId: SCOPE.space_id,
    })
    const picker = renderHook(() => useBlockResolve())
    const offered = async () =>
      (await picker.result.current.searchPages('Ne')).map((item) => item.label)
    // The picker reads the space's pages once and answers from that list after.
    expect(await offered()).toContain('Nested page')
    click(card('Alpha'))

    fireEvent.keyDown(viewport(), { key: 'Delete' })
    await waitFor(() => expect(cardEls()).toHaveLength(2))
    await landed()

    expect(await offered()).not.toContain('Nested page')
  })

  it('keeps the cards, still selected, and says so when the delete is refused', async () => {
    const { pageId, alpha, beta } = await openBoard()
    withBackend((cmd) =>
      cmd === 'delete_blocks_by_ids'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )
    click(card('Alpha'))
    click(card('Beta'), { shiftKey: true })

    fireEvent.keyDown(viewport(), { key: 'Delete' })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(toast.error).toHaveBeenCalledWith(
      t('blockTree.deleteFailedMessage', { failCount: 2, totalCount: 2 }),
    )
    expect(cardEls().map((el) => el.textContent)).toEqual(['Alpha', 'Beta', 'Gamma'])
    expect(selected()).toEqual(['Alpha', 'Beta'])
    expect([alpha, beta].map(isLive)).toEqual([true, true])
    expect(undoStack(pageId)).toHaveLength(0)
  })

  it('with no card selected, Delete deletes nothing and is not the canvas’s', async () => {
    const { alpha, beta, gamma } = await openBoard()
    const app = vi.fn()
    window.addEventListener('keydown', app)
    try {
      fireEvent.keyDown(viewport(), { key: 'Delete' })
      await landed()

      expect(app).toHaveBeenCalledTimes(1)
      expect([alpha, beta, gamma].map(isLive)).toEqual([true, true, true])
    } finally {
      window.removeEventListener('keydown', app)
    }
  })
})

describe('CanvasView and a read of the cards’ properties that races a move', () => {
  /** From now on a read answers only when the test says, with the backend as it stood when asked. */
  function holdReads(): Array<() => void> {
    const answers: Array<() => void> = []
    withBackend((cmd, args) => {
      if (cmd !== 'get_batch_properties') return undefined
      const answer = dispatch(cmd, args)
      return new Promise((resolve) => {
        answers.push(() => resolve(answer))
      })
    })
    return answers
  }

  const reread = (pageId: string) => act(async () => getPageStore(pageId)?.getState().load())

  it('a read that began before a drop and answers after it does not move the card back', async () => {
    const { pageId, alpha, beta } = await openBoard()
    const answers = holdReads()
    await reread(pageId)
    expect(answers).toHaveLength(1)

    drag(card('Alpha'), 200, 100)
    await waitFor(() => expect(storedRect(alpha)).toBe('[200,100,240,120]'))
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(1))
    // Another device moves Beta meanwhile.
    setText(beta, 'canvas_rect', '[800,0,240,120]')
    answers[0]?.()
    await landed()

    expect(places()['Alpha']).toEqual([200, 100])
    // The stale read was dropped for a new one, which holds both moves.
    expect(answers).toHaveLength(2)
    answers[1]?.()
    await landed()
    expect(places()).toEqual({ Alpha: [200, 100], Beta: [800, 0], Gamma: [0, 300] })
  })

  it('a read that answers mid-drag does not move the card under the pointer', async () => {
    const { pageId, alpha } = await openBoard()
    const answers = holdReads()
    await reread(pageId)
    expect(answers).toHaveLength(1)

    press(card('Alpha'))
    moveBy(200, 100)
    answers[0]?.()
    await landed()
    expect(places()['Alpha']).toEqual([200, 100])
    // No read is sent while the button is down.
    expect(answers).toHaveLength(1)

    release()
    await waitFor(() => expect(storedRect(alpha)).toBe('[200,100,240,120]'))
    // Once the write is in, the canvas reads again.
    await waitFor(() => expect(answers).toHaveLength(2))
    answers[1]?.()
    await landed()
    expect(places()['Alpha']).toEqual([200, 100])
  })

  it('a read asked for while a write is out waits for the write', async () => {
    const { pageId, alpha } = await openBoard()
    const answers: Array<() => void> = []
    let land = (): void => {}
    withBackend((cmd, args) => {
      if (cmd === 'set_canvas_properties') {
        // The backend takes the write only when the test says.
        return new Promise((resolve) => {
          land = () => resolve(dispatch(cmd, args))
        })
      }
      if (cmd !== 'get_batch_properties') return undefined
      const answer = dispatch(cmd, args)
      return new Promise((resolve) => {
        answers.push(() => resolve(answer))
      })
    })

    drag(card('Alpha'), 200, 100)
    await reread(pageId)
    // A read sent now would answer with Alpha where it was.
    expect(answers).toHaveLength(0)

    land()
    await waitFor(() => expect(answers).toHaveLength(1))
    answers[0]?.()
    await landed()
    expect(places()['Alpha']).toEqual([200, 100])
    expect(storedRect(alpha)).toBe('[200,100,240,120]')
  })

  it('a moved card keeps its place when the next read fails', async () => {
    const { pageId, alpha } = await openBoard()
    drag(card('Alpha'), 200, 100)
    await waitFor(() => expect(storedRect(alpha)).toBe('[200,100,240,120]'))
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(1))
    let asked = 0
    withBackend((cmd) => {
      if (cmd !== 'get_batch_properties') return undefined
      asked++
      return Promise.reject({ kind: 'database', message: 'disk full' })
    })

    await reread(pageId)
    await landed()

    expect(asked).toBe(1)
    expect(places()).toEqual({ Alpha: [200, 100], Beta: [400, 0], Gamma: [0, 300] })
  })

  it('a moved card keeps its place when a block leaves the page before the next read', async () => {
    const { pageId, alpha, gamma } = await openBoard()
    drag(card('Alpha'), 200, 100)
    await waitFor(() => expect(storedRect(alpha)).toBe('[200,100,240,120]'))
    const answers = holdReads()

    await act(async () => {
      await getPageStore(pageId)?.getState().removeMany([gamma])
    })

    // The read that follows the removal has not answered: the scene is rebuilt from the last one.
    expect(answers).toHaveLength(1)
    expect(places()).toEqual({ Alpha: [200, 100], Beta: [400, 0] })
  })
})
