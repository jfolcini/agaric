/**
 * CanvasView under a finger. On a tablet a tap selects, a drag moves a card or stretches a
 * handle, a hold then a drag draws a marquee, and a hold on a card opens its menu; a second finger
 * gives the gesture up to the camera's pinch. On a touch phone a finger only selects, and the
 * selected card's toolbar offers only *Edit in Blocks view*. Over the mock backend; the fixtures
 * size the viewport, so the board opens at 100 % and a screen pixel is a world pixel.
 *
 * The camera's own half, which d3-zoom reads from touch events, is driven here by touch events sent
 * beside the pointer events; `e2e/canvas-touch.spec.ts` shows it with a real touch pipeline,
 * and a pinch.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
import type { PropertyRow } from '@/lib/bindings'
import { haptic } from '@/lib/haptics'
import { t } from '@/lib/i18n'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { LONG_PRESS_DELAY } from '@/lib/touch-press'
import { useBlockStore } from '@/stores/blocks'
import { PageBlockStoreProvider } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

let touch = true
let phone = false
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => touch }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => phone }))
vi.mock('@/lib/haptics', () => ({ haptic: vi.fn() }))

interface Board {
  pageId: string
  alpha: string
  beta: string
  gamma: string
  container: HTMLElement
  openInOutline: ReturnType<typeof vi.fn<(id: string) => void>>
}

/**
 * Alpha at (0, 0), Beta at (400, 0) and Gamma at (0, 300), drawn. With `edge`, a connector of that
 * style runs from Alpha to Beta, along y = 60.
 */
async function openBoard(edge?: string): Promise<Board> {
  const { pageId, ids } = seedCanvas([
    ['Alpha', '[0,0,240,120]'],
    ['Beta', '[400,0,240,120]'],
    ['Gamma', '[0,300,240,120]'],
  ])
  const connected = edge !== undefined
  if (connected) setText(ids[0] ?? '', `canvas_edge_${ids[1]}`, edge)
  const openInOutline = vi.fn<(id: string) => void>()
  const { container } = render(
    <PageBlockStoreProvider pageId={pageId}>
      <CanvasView pageId={pageId} pageTitle="Board" openInOutline={openInOutline} />
    </PageBlockStoreProvider>,
  )
  await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(3))
  await waitFor(() =>
    expect(screen.queryAllByTestId('canvas-edge')).toHaveLength(connected ? 1 : 0),
  )
  const [alpha = '', beta = '', gamma = ''] = ids
  return { pageId, alpha, beta, gamma, container, openInOutline }
}

const viewport = () => screen.getByTestId('canvas-viewport')
const cardEls = () => screen.queryAllByTestId('canvas-card')

function card(text: string): HTMLElement {
  const el = cardEls().find((c) => c.textContent === text)
  if (!el) throw new Error(`no card "${text}"`)
  return el
}

/** Where each card is drawn, and how large, in world pixels, by its text. */
function boxes(): Record<string, number[]> {
  return Object.fromEntries(
    cardEls().map((el) => [
      el.textContent,
      [
        ...[...el.style.transform.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number),
        Number.parseFloat(el.style.width),
      ],
    ]),
  )
}

const selected = () =>
  cardEls()
    .filter((el) => el.hasAttribute('data-selected'))
    .map((el) => el.textContent)
const editing = () =>
  cardEls()
    .filter((el) => el.hasAttribute('data-editing'))
    .map((el) => el.querySelector('.ProseMirror > p')?.textContent)

/** The viewport pixel that shows world point (`x`, `y`). */
function onScreen(x: number, y: number): { clientX: number; clientY: number } {
  const [tx = 0, ty = 0, k = 1] = [
    ...screen.getByTestId('canvas-world').style.transform.matchAll(/-?\d+(?:\.\d+)?/g),
  ].map(Number)
  return { clientX: x * k + tx, clientY: y * k + ty }
}

/** The first finger down: a second one is not primary. */
const FINGER = { pointerId: 2, pointerType: 'touch', button: 0, isPrimary: true }
const START = { clientX: 300, clientY: 200 }

/** Put the finger down on `el`. A finger's later events go to the element it landed on. */
function touchDown(el: Element, at: object = START): void {
  fireEvent.pointerDown(el, { ...FINGER, buttons: 1, ...at })
}

/** Move the finger that is down on `el` to (`dx`, `dy`) from `START`, or to screen point `at`. */
function touchMove(el: Element, dx: number, dy: number, at?: object): void {
  fireEvent.pointerMove(el, {
    ...FINGER,
    buttons: 1,
    clientX: START.clientX + dx,
    clientY: START.clientY + dy,
    ...at,
  })
}

/** The touch event the finger sends `el` beside its pointer event, as d3-zoom reads it. */
function touchEvent(
  type: 'touchstart' | 'touchmove',
  el: Element,
  at: { clientX: number; clientY: number },
): void {
  const finger = new Touch({ identifier: FINGER.pointerId, target: el, ...at })
  fireEvent(
    el,
    new TouchEvent(type, { bubbles: true, touches: [finger], changedTouches: [finger] }),
  )
}

const touchUp = (el: Element): void => {
  fireEvent.pointerUp(el, { ...FINGER, buttons: 0 })
}

/**
 * The `touchend` that follows the finger's `pointerup`, as Chromium sends it; false when the canvas
 * prevented it, which keeps off the mouse events and the click a browser sends after a tap.
 */
function touchEnd(el: Element): boolean {
  const finger = new Touch({ identifier: FINGER.pointerId, target: el })
  return fireEvent(
    el,
    new TouchEvent('touchend', { bubbles: true, cancelable: true, changedTouches: [finger] }),
  )
}

function tap(el: Element, at: object = START): void {
  touchDown(el, at)
  touchUp(el)
}

/** Two taps on `el` at one time, however long the first takes to render. */
function doubleTap(el: Element): void {
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
  try {
    tap(el)
    tap(el)
  } finally {
    now.mockRestore()
  }
}

/** Put the finger down on `el` and keep it still until the hold lands. */
function hold(el: Element, at: object = START): void {
  vi.useFakeTimers()
  try {
    touchDown(el, at)
    act(() => {
      vi.advanceTimersByTime(LONG_PRESS_DELAY)
    })
  } finally {
    vi.useRealTimers()
  }
}

/** Whether the camera is kept off the finger that is down (`useCanvasController`). */
const fingerHeld = () => viewport().hasAttribute('data-finger')

const undoStack = (pageId: string) => useUndoStore.getState().pages.get(pageId)?.undoStack ?? []

/** The connector from block `source` to block `target` the mock backend holds, or null. */
function storedEdge(source: string, target: string): string | null {
  const rows = dispatch('get_batch_properties', { blockIds: [source] }) as Record<
    string,
    PropertyRow[]
  >
  return rows[source]?.find((row) => row.key === `canvas_edge_${target}`)?.value_text ?? null
}

function dot(cardId: string, side: string): HTMLElement {
  const el = screen
    .queryAllByTestId('canvas-connect-dot')
    .find((d) => d.dataset['dotFor'] === cardId && d.dataset['side'] === side)
  if (!el) throw new Error(`no ${side} dot on ${cardId}`)
  return el
}

const menu = () => screen.queryByRole('dialog', { name: t('canvas.moreActions') })

/** Let the answers given so far land. */
const landed = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

let restoreViewport = (): void => {}

/** What a handler threw: React hands it to the window, where the app logs it (`main.tsx`). */
const thrown: unknown[] = []
const hear = (e: ErrorEvent): void => void thrown.push(e.error)

beforeEach(() => {
  vi.clearAllMocks()
  thrown.length = 0
  window.addEventListener('error', hear)
  restoreViewport = sizeCanvasViewport()
  seedBlocks()
  useResolveStore.setState({ cache: new Map(), version: 0 })
  useSpaceStore.setState({ currentSpaceId: SCOPE.space_id })
  useUndoStore.setState({ pages: new Map() })
  // The card being edited is the focused block, and every board here has the same ids.
  useBlockStore.setState({ focusedBlockId: null })
  touch = true
  phone = false
  withBackend()
})

afterEach(() => {
  vi.useRealTimers()
  restoreViewport()
  window.removeEventListener('error', hear)
  expect.soft(thrown).toEqual([])
})

describe('CanvasView on a tablet: taps and drags', () => {
  it('a tap selects a card, another tap the other, and a tap on empty canvas clears', async () => {
    const { container } = await openBoard()

    tap(card('Alpha'))
    // A tap keeps its click: a link in the card is followed by it.
    expect(touchEnd(card('Alpha'))).toBe(true)
    expect(selected()).toEqual(['Alpha'])
    expect(screen.getAllByTestId('canvas-resize-handle')).toHaveLength(8)
    expect(screen.getAllByTestId('canvas-connect-dot')).toHaveLength(4)
    expect(await axe(container)).toHaveNoViolations()

    tap(card('Beta'))
    expect(selected()).toEqual(['Beta'])
    tap(viewport(), onScreen(300, 200))
    expect(selected()).toEqual([])
  })

  it('a drag moves the card under the finger, which the camera is kept off, as one write and one undo step', async () => {
    const { pageId, alpha, beta } = await openBoard()
    expect(fingerHeld()).toBe(false)

    touchDown(card('Alpha'))
    touchEvent('touchstart', card('Alpha'), START)
    expect(fingerHeld()).toBe(true)
    expect(viewport()).not.toHaveAttribute('data-moving')
    touchMove(card('Alpha'), 203, 96)
    expect(selected()).toEqual(['Alpha'])
    expect(boxes()['Alpha']).toEqual([200, 100, 240])
    touchUp(viewport())
    expect(fingerHeld()).toBe(false)

    await waitFor(() => expect(storedRect(alpha)).toBe('[200,100,240,120]'))
    expect(storedRect(beta)).toBe('[400,0,240,120]')
    expect(undoStack(pageId)).toHaveLength(1)
  })

  it('a finger’s capture moving from the card to the viewport does not end its drag; the viewport losing it does', async () => {
    const { alpha } = await openBoard()

    touchDown(card('Alpha'))
    touchMove(card('Alpha'), 100, 0)
    // The card held the finger until the drag took it for the viewport.
    fireEvent.lostPointerCapture(card('Alpha'), FINGER)
    touchMove(viewport(), 200, 0)
    expect(boxes()['Alpha']).toEqual([200, 0, 240])

    fireEvent.lostPointerCapture(viewport(), FINGER)
    expect(boxes()['Alpha']).toEqual([0, 0, 240])
    expect(fingerHeld()).toBe(false)
    await landed()
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
  })

  it('a drag on empty canvas is the camera’s: no marquee, no card moved, the selection kept', async () => {
    const { alpha } = await openBoard()
    tap(card('Alpha'))
    const [from, to] = [onScreen(-100, -100), onScreen(500, 60)]

    touchDown(viewport(), from)
    touchEvent('touchstart', viewport(), from)
    expect(fingerHeld()).toBe(false)
    expect(viewport()).toHaveAttribute('data-moving')
    touchMove(viewport(), 0, 0, to)
    touchEvent('touchmove', viewport(), to)
    // The world point the finger landed on stays under it.
    expect(onScreen(-100, -100)).toEqual(to)
    expect(screen.getByTestId('canvas-marquee').hidden).toBe(true)
    touchUp(viewport())

    expect(selected()).toEqual(['Alpha'])
    expect(fingerHeld()).toBe(false)
    await landed()
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
  })

  it('a drag of a handle resizes the card', async () => {
    const { alpha } = await openBoard()
    tap(card('Alpha'))
    const east = screen
      .getAllByTestId('canvas-resize-handle')
      .find((h) => h.dataset['handle'] === 'e') as HTMLElement

    touchDown(east)
    expect(fingerHeld()).toBe(true)
    touchMove(east, 103, 0)
    touchUp(viewport())

    expect(boxes()['Alpha']).toEqual([0, 0, 340])
    await waitFor(() => expect(storedRect(alpha)).toBe('[0,0,340,120]'))
  })

  it('a drag from a dot onto another card connects them', async () => {
    const { alpha, beta } = await openBoard()
    tap(card('Alpha'))
    const right = dot(alpha, 'right')

    touchDown(right, onScreen(260, 60))
    expect(fingerHeld()).toBe(true)
    touchMove(right, 0, 0, onScreen(520, 60))
    touchUp(viewport())

    await waitFor(() => expect(storedEdge(alpha, beta)).toBe('{}'))
  })

  it('a second finger gives the drag up: the card goes back, nothing is sent and the camera has both', async () => {
    const { pageId, alpha } = await openBoard()

    touchDown(card('Alpha'))
    touchMove(card('Alpha'), 203, 96)
    expect(boxes()['Alpha']).toEqual([200, 100, 240])
    fireEvent.pointerDown(card('Beta'), { ...FINGER, pointerId: 3, isPrimary: false, buttons: 1 })

    expect(boxes()['Alpha']).toEqual([0, 0, 240])
    expect(fingerHeld()).toBe(false)
    touchMove(viewport(), 400, 300)
    touchUp(viewport())
    expect(boxes()['Alpha']).toEqual([0, 0, 240])
    await landed()
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(undoStack(pageId)).toHaveLength(0)
  })

  it('a second finger landing before the first is held takes the hold away: the pinch stays the camera’s', async () => {
    await openBoard()

    vi.useFakeTimers()
    try {
      touchDown(viewport(), onScreen(-100, -100))
      fireEvent.pointerDown(viewport(), {
        ...FINGER,
        pointerId: 3,
        isPrimary: false,
        buttons: 1,
        ...onScreen(500, 200),
      })
      act(() => {
        vi.advanceTimersByTime(LONG_PRESS_DELAY)
      })
    } finally {
      vi.useRealTimers()
    }

    expect(fingerHeld()).toBe(false)
  })
})

describe('CanvasView on a tablet: a hold', () => {
  it('on empty canvas, then a drag, draws a marquee that selects every card it touches', async () => {
    await openBoard()
    const marquee = screen.getByTestId('canvas-marquee')
    const [from, to] = [onScreen(-50, -50), onScreen(500, 60)]

    // The camera began a pan as the finger landed.
    vi.useFakeTimers()
    try {
      touchDown(viewport(), from)
      touchEvent('touchstart', viewport(), from)
      act(() => {
        vi.advanceTimersByTime(LONG_PRESS_DELAY)
      })
    } finally {
      vi.useRealTimers()
    }
    // From here the finger is the marquee's, not the camera's pan.
    expect(fingerHeld()).toBe(true)
    touchMove(viewport(), 0, 0, to)
    touchEvent('touchmove', viewport(), to)
    expect(onScreen(-50, -50)).toEqual(from)
    expect(marquee.hidden).toBe(false)
    expect(selected()).toEqual(['Alpha', 'Beta'])
    touchUp(viewport())

    expect(marquee.hidden).toBe(true)
    expect(selected()).toEqual(['Alpha', 'Beta'])
    expect(fingerHeld()).toBe(false)
  })

  it('that has not lasted is no hold: the drag stays the camera’s', async () => {
    await openBoard()

    vi.useFakeTimers()
    touchDown(viewport(), onScreen(-50, -50))
    act(() => {
      vi.advanceTimersByTime(LONG_PRESS_DELAY - 1)
    })
    touchMove(viewport(), 0, 0, onScreen(500, 60))
    // The hold's time passing after the finger moved changes nothing.
    act(() => {
      vi.advanceTimersByTime(LONG_PRESS_DELAY)
    })

    expect(fingerHeld()).toBe(false)
    expect(screen.getByTestId('canvas-marquee').hidden).toBe(true)
    expect(selected()).toEqual([])
  })

  it('on a card selects it and, let go, opens its menu', async () => {
    const { container } = await openBoard()

    hold(card('Alpha'))
    expect(selected()).toEqual(['Alpha'])
    expect(vi.mocked(haptic).mock.calls).toEqual([['tick']])
    expect(menu()).toBeNull()
    touchUp(card('Alpha'))
    // No mouse events after this release: their `mousedown` would take the focus from the menu,
    // which closes it.
    expect(touchEnd(card('Alpha'))).toBe(false)

    await waitFor(() => expect(menu()).not.toBeNull())
    expect(
      within(menu() as HTMLElement).getByRole('button', { name: t('canvas.editText') }),
    ).toBeInTheDocument()
    expect(selected()).toEqual(['Alpha'])
    expect(await axe(container)).toHaveNoViolations()
  })

  it('on a card outlasts the drift the outline’s long press allows, where a mouse’s press would be a drag', async () => {
    await openBoard()

    vi.useFakeTimers()
    try {
      touchDown(card('Alpha'))
      touchMove(card('Alpha'), 4, 4)
      act(() => {
        vi.advanceTimersByTime(LONG_PRESS_DELAY)
      })
    } finally {
      vi.useRealTimers()
    }
    touchUp(card('Alpha'))

    await waitFor(() => expect(menu()).not.toBeNull())
  })

  it('on a card of a larger selection keeps the selection, whose menu it opens', async () => {
    await openBoard()
    hold(viewport(), onScreen(-50, -50))
    touchMove(viewport(), 0, 0, onScreen(500, 60))
    touchUp(viewport())
    expect(selected()).toEqual(['Alpha', 'Beta'])

    hold(card('Beta'))
    touchUp(card('Beta'))

    await waitFor(() => expect(menu()).not.toBeNull())
    expect(selected()).toEqual(['Alpha', 'Beta'])
    // Only what is done to several cards at once.
    expect(
      within(menu() as HTMLElement)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([t('canvas.selectMore'), t('action.delete')])
  })

  it('Select more in the menu has taps add and take off cards, until none is selected', async () => {
    await openBoard()
    hold(card('Alpha'))
    touchUp(card('Alpha'))
    await waitFor(() => expect(menu()).not.toBeNull())
    fireEvent.click(
      within(menu() as HTMLElement).getByRole('button', { name: t('canvas.selectMore') }),
    )
    expect(toast).toHaveBeenCalledWith(t('canvas.selectMoreHint'), expect.anything())

    tap(card('Beta'))
    expect(selected()).toEqual(['Alpha', 'Beta'])
    // The second tap takes it off again: it is no double tap, which would edit it.
    tap(card('Beta'))
    expect(selected()).toEqual(['Alpha'])
    expect(editing()).toEqual([])
    tap(card('Gamma'))
    expect(selected()).toEqual(['Alpha', 'Gamma'])

    // Empty, the selection ends it, whatever the next gesture is: here a hold.
    tap(viewport(), onScreen(300, 200))
    expect(selected()).toEqual([])
    hold(card('Alpha'))
    touchUp(card('Alpha'))
    expect(selected()).toEqual(['Alpha'])
    tap(card('Beta'))
    expect(selected()).toEqual(['Beta'])
  })

  it('on a card, then a drag, moves the card and opens no menu', async () => {
    const { alpha } = await openBoard()

    hold(card('Alpha'))
    touchMove(card('Alpha'), 203, 96)
    expect(screen.getByTestId('canvas-marquee').hidden).toBe(true)
    touchUp(viewport())

    expect(boxes()['Alpha']).toEqual([200, 100, 240])
    await waitFor(() => expect(storedRect(alpha)).toBe('[200,100,240,120]'))
    expect(menu()).toBeNull()
  })

  it('on empty canvas, let go where it landed, does nothing: the selection stays and no menu opens', async () => {
    await openBoard()
    tap(card('Alpha'))

    hold(viewport(), onScreen(300, 200))
    touchUp(viewport())
    await landed()

    expect(selected()).toEqual(['Alpha'])
    expect(menu()).toBeNull()
  })

  it('on a connector’s label, a handle or a dot is none: no tick, and let go it is a tap', async () => {
    const { alpha } = await openBoard('{"label":"causes"}')

    const label = screen.getByTestId('canvas-edge-label')
    hold(label, onScreen(320, 60))
    touchUp(label)
    expect(screen.getByTestId('canvas-edge')).toHaveAttribute('data-selected')

    tap(card('Alpha'))
    const east = screen
      .getAllByTestId('canvas-resize-handle')
      .find((h) => h.dataset['handle'] === 'e') as HTMLElement
    hold(east)
    touchUp(east)
    await landed()
    expect(selected()).toEqual(['Alpha'])
    expect(menu()).toBeNull()

    const top = dot(alpha, 'top')
    hold(top, onScreen(120, -20))
    fireEvent.pointerCancel(top, FINGER)

    expect(haptic).not.toHaveBeenCalled()
  })

  it('on another card while one is edited opens no menu: there is no toolbar while editing', async () => {
    await openBoard()
    doubleTap(card('Alpha'))
    await waitFor(() => expect(editing()).toEqual(['Alpha']))

    hold(card('Beta'))
    touchUp(card('Beta'))
    await landed()

    expect(menu()).toBeNull()
  })

  it('keeps the browser’s own long-press menu off what a finger presses, and a mouse’s off a card, whose menu opens', async () => {
    await openBoard()

    touchDown(card('Alpha'))
    expect(fireEvent.contextMenu(card('Alpha')), 'a finger').toBe(false)
    // The finger's own opens as it is let go (`a hold`), not under it.
    expect(menu()).toBeNull()
    touchUp(card('Alpha'))

    // A Ctrl+click on a Mac presses the main button and asks for the menu.
    const mouse = { pointerId: 1, pointerType: 'mouse', button: 0, ctrlKey: true }
    fireEvent.pointerDown(card('Beta'), mouse)
    expect(fireEvent.contextMenu(card('Beta')), 'a mouse').toBe(false)
    fireEvent.pointerUp(card('Beta'), mouse)
    expect(menu()).not.toBeNull()
    expect(selected()).toEqual(['Beta'])
    // A right click asks for it with nothing pressed; on empty canvas it is the browser’s.
    fireEvent.pointerDown(card('Alpha'), { ...mouse, button: 2, ctrlKey: false })
    expect(fireEvent.contextMenu(card('Alpha')), 'a right click').toBe(false)
    expect(selected()).toEqual(['Alpha'])
    expect(fireEvent.contextMenu(screen.getByTestId('canvas-viewport')), 'no card').toBe(true)
  })

  it('a right-click opens the menu of a card that was not selected', async () => {
    await openBoard()
    expect(selected()).toEqual([])

    fireEvent.contextMenu(card('Beta'))

    expect(menu()).not.toBeNull()
    expect(selected()).toEqual(['Beta'])
  })

  it('a right-click on one of several selected cards opens the menu of them all', async () => {
    await openBoard()
    fireEvent.keyDown(screen.getByTestId('canvas-viewport'), { key: 'a', ctrlKey: true })
    expect(selected()).toEqual(['Alpha', 'Beta', 'Gamma'])

    fireEvent.contextMenu(card('Beta'))

    expect(menu()).not.toBeNull()
    expect(selected()).toEqual(['Alpha', 'Beta', 'Gamma'])
  })

  it('a tap is no hold: the hold’s time passing after the finger is up opens no menu and selects nothing', async () => {
    await openBoard()

    vi.useFakeTimers()
    try {
      tap(card('Alpha'))
      tap(viewport(), onScreen(300, 200))
      act(() => {
        vi.advanceTimersByTime(LONG_PRESS_DELAY)
      })
    } finally {
      vi.useRealTimers()
    }
    await landed()

    expect(selected()).toEqual([])
    expect(fingerHeld()).toBe(false)
    expect(menu()).toBeNull()
  })
})

describe('CanvasView on a tablet: a double tap', () => {
  it('on empty canvas adds a card there and edits it, and keeps the mouse events off it', async () => {
    const { pageId } = await openBoard()
    const at = onScreen(500, 400)
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    tap(viewport(), at)
    expect(touchEnd(viewport())).toBe(true)
    tap(viewport(), at)
    now.mockRestore()

    // Their `mousedown` would take the focus from the new card's editor.
    expect(touchEnd(viewport())).toBe(false)
    await waitFor(() => expect(editing()).toHaveLength(1))
    // Its middle where the finger was.
    expect(Object.values(boxes())).toContainEqual([380, 340, 240])
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(1))
  })

  it('in two places is two taps', async () => {
    await openBoard()
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    tap(viewport(), onScreen(500, 400))
    tap(viewport(), onScreen(560, 400))
    now.mockRestore()
    await landed()

    expect(cardEls()).toHaveLength(3)
  })

  it('on a connector edits its label', async () => {
    await openBoard('{}')
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    tap(viewport(), onScreen(320, 60))
    tap(viewport(), onScreen(320, 60))
    now.mockRestore()

    expect(
      await screen.findByRole('textbox', { name: t('canvas.connectorLabelField') }),
    ).toBeInTheDocument()
    // The label tapped is gone, and its `touchend` with it: the next tap keeps its click.
    tap(card('Alpha'))
    expect(touchEnd(card('Alpha'))).toBe(true)
  })
})

describe('CanvasView on a tablet: what it offers', () => {
  it('an empty canvas offers Add card, and does not send the user to the Blocks view', async () => {
    const { pageId } = seedCanvas([])
    render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" />
      </PageBlockStoreProvider>,
    )

    expect(await screen.findByRole('heading', { name: t('canvas.empty') })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: t('canvas.addCard') })).toHaveLength(2)
    expect(screen.queryByText(t('canvas.emptyHintTouch'))).toBeNull()
    // No mouse to double-click with.
    expect(screen.queryByText(t('canvas.emptyHint'))).toBeNull()
  })

  it('a dot’s hit area stands clear of a handle’s, and the toolbar clear of the dot’s', async () => {
    // Half of `--touch-target`: how far a hit area reaches from the middle of its handle or dot.
    const reach = 22
    await openBoard()

    tap(card('Alpha'))
    const top = screen
      .getAllByTestId('canvas-connect-dot')
      .find((d) => d.dataset['side'] === 'top') as HTMLElement
    // How far the dot's middle stands above the card's top edge, where a handle's middle is.
    const out = -Number(/translate\(0px, (-?\d+)px\)$/.exec(top.style.transform)?.[1])
    expect(out - reach).toBeGreaterThanOrEqual(reach)

    // The test DOM gives the toolbar no height: its top is its bottom.
    const toolbarY = Number(
      /, (-?\d+(?:\.\d+)?)px\)$/.exec(screen.getByTestId('canvas-toolbar').style.transform)?.[1],
    )
    expect(toolbarY).toBeLessThan(onScreen(0, 0).clientY - out - reach)
  })
})

describe('CanvasView on a touch phone', () => {
  beforeEach(() => {
    phone = true
  })

  it('a tap selects a card, and its toolbar holds only Edit in Blocks view, which opens the outline at it', async () => {
    const { alpha, beta, container, openInOutline } = await openBoard()

    tap(card('Alpha'))
    expect(selected()).toEqual(['Alpha'])
    const toolbar = screen.getByTestId('canvas-toolbar')
    expect(within(toolbar).getAllByRole('button')).toHaveLength(1)
    expect(within(toolbar).queryByRole('radio')).toBeNull()
    expect(toolbar).toHaveAccessibleName('Alpha')
    // The test DOM gives the toolbar no height: its top is its bottom, the toolbar's gap (8 px)
    // above the card, with no dots to stand clear of.
    expect(toolbar.style.transform).toBe(
      `translate(${onScreen(0, 0).clientX}px, ${onScreen(0, 0).clientY - 8}px)`,
    )
    expect(await axe(container)).toHaveNoViolations()

    fireEvent.click(within(toolbar).getByRole('button', { name: t('canvas.editInOutline') }))
    expect(openInOutline.mock.calls).toEqual([[alpha]])

    tap(card('Beta'))
    const next = screen.getByTestId('canvas-toolbar')
    expect(next).toHaveAccessibleName('Beta')
    fireEvent.click(within(next).getByRole('button', { name: t('canvas.editInOutline') }))
    expect(openInOutline.mock.calls).toEqual([[alpha], [beta]])
  })

  it('shows no handle, no dot and no Add card', async () => {
    await openBoard()

    tap(card('Alpha'))

    expect(selected()).toEqual(['Alpha'])
    expect(screen.queryAllByTestId('canvas-resize-handle')).toHaveLength(0)
    expect(screen.queryAllByTestId('canvas-connect-dot')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: t('canvas.addCard') })).toBeNull()
  })

  it('a drag that starts on a card moves nothing, selects nothing and is left to the camera', async () => {
    const { pageId, alpha } = await openBoard()

    touchDown(card('Alpha'))
    expect(fingerHeld()).toBe(false)
    touchMove(card('Alpha'), 203, 96)
    touchUp(card('Alpha'))

    expect(boxes()['Alpha']).toEqual([0, 0, 240])
    expect(selected()).toEqual([])
    await landed()
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
    expect(undoStack(pageId)).toHaveLength(0)
  })

  it('a hold opens no card menu, leaving the browser’s own, and draws no marquee, and a double tap opens no editor', async () => {
    await openBoard()

    hold(card('Alpha'))
    expect(fireEvent.contextMenu(card('Alpha')), 'the browser’s own menu').toBe(true)
    touchUp(card('Alpha'))
    await landed()
    expect(selected()).toEqual(['Alpha'])
    expect(menu()).toBeNull()

    hold(viewport(), onScreen(-50, -50))
    expect(fingerHeld()).toBe(false)
    touchMove(viewport(), 0, 0, onScreen(500, 60))
    touchUp(viewport())
    expect(screen.getByTestId('canvas-marquee').hidden).toBe(true)
    expect(selected()).toEqual(['Alpha'])

    doubleTap(card('Beta'))
    await landed()
    expect(selected()).toEqual(['Beta'])
    expect(cardEls().filter((el) => el.hasAttribute('data-editing'))).toEqual([])
  })

  it('a tap on a connector selects nothing: its toolbar would edit it', async () => {
    await openBoard('{}')

    tap(viewport(), onScreen(320, 60))

    expect(screen.getByTestId('canvas-edge')).not.toHaveAttribute('data-selected')
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('with several cards selected, by the keys, there is no toolbar', async () => {
    await openBoard()

    tap(card('Alpha'))
    fireEvent.keyDown(viewport(), { key: 'a', ctrlKey: true })

    expect(selected()).toEqual(['Alpha', 'Beta', 'Gamma'])
    expect(screen.queryByTestId('canvas-toolbar')).toBeNull()
  })
})

describe('CanvasView in a narrow mouse window', () => {
  it('is no phone: the toolbar is the full one, and the handles, dots and Add card show', async () => {
    touch = false
    phone = true
    await openBoard()

    fireEvent.pointerDown(card('Alpha'), { pointerId: 1, pointerType: 'mouse', button: 0 })
    fireEvent.pointerUp(viewport(), { pointerId: 1, pointerType: 'mouse', button: 0 })

    const toolbar = screen.getByRole('toolbar', { name: t('canvas.toolbarLabel') })
    expect(
      within(toolbar).getByRole('button', { name: t('canvas.moreActions') }),
    ).toBeInTheDocument()
    expect(screen.getAllByTestId('canvas-resize-handle')).toHaveLength(8)
    expect(screen.getAllByTestId('canvas-connect-dot')).toHaveLength(4)
    expect(screen.getByRole('button', { name: t('canvas.addCard') })).toBeInTheDocument()
  })
})

describe('CanvasView under a finger: a refused write', () => {
  it('snaps the dragged card back and says why', async () => {
    const { alpha } = await openBoard()
    withBackend((cmd) =>
      cmd === 'set_canvas_properties'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )

    touchDown(card('Alpha'))
    touchMove(card('Alpha'), 203, 96)
    touchUp(viewport())

    await waitFor(() => expect(boxes()['Alpha']).toEqual([0, 0, 240]))
    expect(toast.error).toHaveBeenCalledWith(t('canvas.moveFailed', { reason: 'disk full' }))
    expect(storedRect(alpha)).toBe('[0,0,240,120]')
  })
})
