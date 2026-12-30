/**
 * The canvas's camera: where a board opens, first and when come back to, what the wheel does with
 * Shift, over a drag and on the toolbar, and a drag at the viewport's edge. Over the mock backend;
 * the fixtures give the viewport 1,000 × 600 px.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  SCOPE,
  seedCanvas,
  setText,
  sizeCanvasViewport,
  storedRect,
  withBackend,
} from '@/components/canvas/__tests__/canvas-fixtures'
import { CanvasView } from '@/components/canvas/CanvasView'
import { runBackChain } from '@/lib/back-chain'
import { t } from '@/lib/i18n'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { useNavigationStore } from '@/stores/navigation'
import { PageBlockStoreProvider } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

let phone = false
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => phone }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => phone }))

type Seed = ReadonlyArray<readonly [text: string, rect?: string]>

const NEAR: Seed = [
  ['Alpha', '[0,0,240,120]'],
  ['Beta', '[400,0,240,120]'],
]
/** Too wide to read when fitted: cards show only titles. */
const WIDE: Seed = [
  ['Far', '[4000,3000,240,120]'],
  ['First', '[100,50,240,120]'],
]

let boards = 0
/** A canvas page of its own: the place a board was left at is kept by page. */
function seed(cards: Seed): { pageId: string; ids: string[] } {
  // The mock's ids start over in every test.
  for (let i = 0; i < boards; i++) seedCanvas([], `Other ${i}`)
  boards += 1
  return seedCanvas(cards)
}

async function open(pageId: string): Promise<{ leave: () => void; container: HTMLElement }> {
  const { unmount, container } = render(
    <PageBlockStoreProvider pageId={pageId}>
      <CanvasView pageId={pageId} pageTitle="Board" />
    </PageBlockStoreProvider>,
  )
  await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).not.toHaveLength(0))
  return { leave: unmount, container }
}

const viewport = () => screen.getByTestId('canvas-viewport')
const card = (text: string) => screen.getByRole('treeitem', { name: text })
const selected = () =>
  screen.queryAllByRole('treeitem', { selected: true }).map((el) => el.getAttribute('aria-label'))

/** The camera's translation and zoom, as the world's transform holds them. */
function camera(): number[] {
  const world = screen.getByTestId('canvas-world').style.transform
  return [...world.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number)
}

/** Where card `text` is drawn, in the viewport's pixels. */
function placeOnScreen(text: string): [number, number] {
  const [tx = 0, ty = 0, k = 1] = camera()
  const [x = 0, y = 0] = [...card(text).style.transform.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number)
  return [x * k + tx, y * k + ty]
}

const MOUSE = { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0 }
const press = (el: Element, clientX: number, clientY: number) =>
  fireEvent.pointerDown(el, { ...MOUSE, buttons: 1, clientX, clientY })
const move = (clientX: number, clientY: number) =>
  fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, clientX, clientY })
const release = () => fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0 })

const undoSteps = (pageId: string) =>
  useUndoStore.getState().pages.get(pageId)?.undoStack.length ?? 0

/** Runs the animation frames asked for so far, at the time given: the test DOM never does. */
function drivenFrames(): (now: number) => void {
  let queue: FrameRequestCallback[] = []
  const raf = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((run) => {
    queue.push(run)
    return queue.length
  })
  const now = vi.spyOn(performance, 'now').mockReturnValue(0)
  onTestFinished(() => {
    raf.mockRestore()
    now.mockRestore()
  })
  return (at) => {
    const due = queue
    queue = []
    act(() => due.forEach((run) => run(at)))
  }
}

let restoreViewport = (): void => {}

beforeEach(() => {
  phone = false
  restoreViewport = sizeCanvasViewport()
  seedBlocks()
  useResolveStore.setState({ cache: new Map(), version: 0 })
  useSpaceStore.setState({ currentSpaceId: SCOPE.space_id })
  useUndoStore.setState({ pages: new Map() })
  useNavigationStore.setState({ selectedBlockId: null })
  withBackend()
})

afterEach(() => restoreViewport())

describe('where a canvas opens', () => {
  it('come back to, it is where it was left, with what was selected', async () => {
    const { pageId } = seed(NEAR)
    const first = await open(pageId)
    const opened = camera()
    fireEvent.wheel(viewport(), { deltaX: 30, deltaY: -40 })
    press(card('Beta'), 600, 300)
    release()
    const left = camera()
    expect(left).toEqual([(opened[0] ?? 0) - 30, (opened[1] ?? 0) + 40, 1])
    first.leave()

    const { container } = await open(pageId)

    expect(camera()).toEqual(left)
    expect(selected()).toEqual(['Beta'])
    expect(await axe(container)).toHaveNoViolations()
  })

  it('come back to with the camera never moved, it is fitted to what is on it now', async () => {
    const { pageId, ids } = seed(NEAR)
    const first = await open(pageId)
    first.leave()
    setText(ids[1] ?? '', 'canvas_rect', '[2400,0,240,120]')

    await open(pageId)

    const [x] = placeOnScreen('Beta')
    expect(x).toBeLessThan(1000)
  })

  it('left with no card in sight, it is fitted again', async () => {
    const { pageId } = seed(NEAR)
    const first = await open(pageId)
    const opened = camera()
    fireEvent.wheel(viewport(), { deltaX: 5000, deltaY: 0 })
    first.leave()

    await open(pageId)

    expect(camera()).toEqual(opened)
  })

  it('come back to by way of a card, it is at that card', async () => {
    const { pageId, ids } = seed(WIDE)
    const first = await open(pageId)
    fireEvent.wheel(viewport(), { deltaX: 30, deltaY: 0 })
    first.leave()
    useNavigationStore.setState({ selectedBlockId: ids[0] ?? '' })

    await open(pageId)

    await waitFor(() => expect(selected()).toEqual(['Far']))
    expect(placeOnScreen('Far')).toEqual([380, 240])
  })

  it('a phone opens a board too wide to read at its first card, and a mouse sees it whole', async () => {
    const { pageId } = seed(WIDE)
    const desktop = await open(pageId)
    expect(camera()[2]).toBeLessThan(0.45)
    desktop.leave()
    phone = true

    await open(pageId)

    expect(camera()[2]).toBe(1)
    const [x, y] = placeOnScreen('First')
    expect(x).toBe(y)
    expect(x).toBeGreaterThan(0)
    expect(x).toBeLessThan(100)
  })
})

describe('the wheel on a canvas', () => {
  it('pans sideways with Shift, for a webview that does not turn it itself', async () => {
    await open(seed(NEAR).pageId)
    const [x = 0, y] = camera()

    // The test DOM's wheel events have no keys.
    const wheelWithShift = (delta: object): void => {
      const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...delta })
      Object.defineProperty(event, 'shiftKey', { value: true })
      fireEvent(viewport(), event)
    }

    wheelWithShift({ deltaY: 60 })
    expect(camera()).toEqual([x - 60, y, 1])
    // Turned already.
    wheelWithShift({ deltaX: 40 })
    expect(camera()).toEqual([x - 100, y, 1])
  })

  it('over the toolbar is the canvas’s', async () => {
    await open(seed(NEAR).pageId)
    press(card('Alpha'), 300, 300)
    release()
    const [x, y = 0] = camera()

    const kept = fireEvent.wheel(screen.getByRole('toolbar', { name: t('canvas.toolbarLabel') }), {
      deltaY: 50,
    })

    expect(kept).toBe(false)
    expect(camera()).toEqual([x, y - 50, 1])
  })

  it('while a card is dragged leaves the card under the pointer', async () => {
    const { pageId, ids } = seed(NEAR)
    await open(pageId)
    const [x, y] = placeOnScreen('Alpha')
    press(card('Alpha'), x + 20, y + 20)
    move(x + 120, y + 70)
    expect(placeOnScreen('Alpha')).toEqual([x + 100, y + 50])

    const frame = drivenFrames()
    fireEvent.wheel(viewport(), { deltaX: 200, deltaY: 0 })
    frame(0)

    expect(placeOnScreen('Alpha')).toEqual([x + 100, y + 50])
    release()
    await waitFor(() => expect(storedRect(ids[0] ?? '')).toBe('[300,50,240,120]'))
    expect(undoSteps(pageId)).toBe(1)
  })
})

describe('a drag at the viewport’s edge', () => {
  it('pans on with the card under the pointer, stops away from the edge, and is one undo step', async () => {
    const { pageId, ids } = seed(NEAR)
    await open(pageId)
    const [x, y] = placeOnScreen('Alpha')
    const [tx = 0] = camera()
    const frame = drivenFrames()

    press(card('Alpha'), x, y)
    move(995, y)
    for (let at = 0; at <= 1000; at += 100) frame(at)

    const [panned = 0] = camera()
    expect(panned).toBeLessThan(tx - 300)
    expect(viewport()).toHaveAttribute('data-grabbing')
    expect(Math.abs((placeOnScreen('Alpha')[0] ?? 0) - 995)).toBeLessThanOrEqual(5)

    move(500, y)
    frame(1100)
    frame(1200)
    expect(camera()[0]).toBe(panned)
    release()
    frame(1300)
    await waitFor(() => expect(storedRect(ids[0] ?? '')).not.toBe('[0,0,240,120]'))
    expect(undoSteps(pageId)).toBe(1)
  })

  it('Esc puts the card back where it was, however far the canvas went', async () => {
    const { pageId, ids } = seed(NEAR)
    await open(pageId)
    const [x, y] = placeOnScreen('Alpha')
    const frame = drivenFrames()
    press(card('Alpha'), x, y)
    move(995, y)
    for (let at = 0; at <= 500; at += 100) frame(at)
    const [panned] = camera()

    fireEvent.keyDown(viewport(), { key: 'Escape' })
    frame(600)
    frame(700)

    expect(camera()[0]).toBe(panned)
    expect(card('Alpha').style.transform).toBe('translate(0px, 0px)')
    expect(storedRect(ids[0] ?? '')).toBe('[0,0,240,120]')
    expect(undoSteps(pageId)).toBe(0)
  })

  it('a marquee keeps the corner it began at', async () => {
    await open(seed(NEAR).pageId)
    const [x, y] = placeOnScreen('Alpha')
    const frame = drivenFrames()

    press(viewport(), x - 20, y - 20)
    move(995, y + 10)
    for (let at = 0; at <= 1500; at += 100) frame(at)

    // Alpha is out of sight on the left by now.
    expect(placeOnScreen('Alpha')[0]).toBeLessThan(-240)
    expect(selected()).toContain('Alpha')
    release()
  })
})

describe('what shows that the canvas or a card is held', () => {
  it('marks a dragged card and a canvas dragged by the mouse, not a marquee', async () => {
    await open(seed(NEAR).pageId)
    const held = () => viewport().hasAttribute('data-grabbing')

    press(card('Alpha'), 300, 300)
    expect(held()).toBe(false)
    move(340, 340)
    expect(held()).toBe(true)
    release()
    expect(held()).toBe(false)

    press(viewport(), 10, 10)
    move(60, 60)
    expect(held()).toBe(false)
    release()

    const at = { button: 1, view: window, clientX: 10, clientY: 10 }
    fireEvent.mouseDown(viewport(), at)
    expect(held()).toBe(true)
    fireEvent.mouseUp(window, at)
    expect(held()).toBe(false)
  })
})

describe('Android’s Back on a canvas', () => {
  it('ends the selection first, and only then is the page’s', async () => {
    await open(seed(NEAR).pageId)
    press(card('Alpha'), 300, 300)
    release()
    expect(selected()).toEqual(['Alpha'])

    let used = false
    act(() => {
      used = runBackChain()
    })
    expect(used).toBe(true)
    expect(selected()).toEqual([])
    expect(runBackChain()).toBe(false)
  })
})
