/**
 * CanvasView's connector selection and styling: a click within 6 screen pixels of a
 * connector selects it alone, a dot over it stays a dot, its toolbar restyles it as one write and
 * one undo step keeping what it does not know, Delete removes it, Esc lets go of it, and a drop
 * onto a card the source already runs to selects that connector. Its label field, opened by a
 * double-click or the toolbar's Label, writes a trimmed label the same way, a blank one removing
 * it; its chip sits at the connector's midpoint and hides zoomed far out. Over the mock backend;
 * the fixtures size the viewport, so a board that fits opens at 100 %.
 * `e2e/canvas-connector-style.spec.ts` runs the same on the real backend.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  SCOPE,
  seedCanvas,
  setText,
  sizeCanvasViewport,
  withBackend,
} from '@/components/canvas/__tests__/canvas-fixtures'
import { CanvasView } from '@/components/canvas/CanvasView'
import type { PropertyRow } from '@/lib/bindings'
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

type Seed = ReadonlyArray<readonly [text: string, rect: string]>

/**
 * By default Alpha at (0, 0), Beta at (400, 0) and Gamma at (0, 300), each 240 × 120, and a
 * connector from Alpha to Beta stored as `edge`: it runs along y = 60 from x = 240 to Beta.
 */
async function openBoard(
  edge: string | null = '{}',
  cards: Seed = [
    ['Alpha', '[0,0,240,120]'],
    ['Beta', '[400,0,240,120]'],
    ['Gamma', '[0,300,240,120]'],
  ],
): Promise<Board> {
  const { pageId, ids } = seedCanvas(cards)
  const [alpha = '', beta = '', gamma = ''] = ids
  if (edge !== null) setText(alpha, `canvas_edge_${beta}`, edge)
  const { container } = render(
    <PageBlockStoreProvider pageId={pageId}>
      <CanvasView pageId={pageId} pageTitle="Board" />
    </PageBlockStoreProvider>,
  )
  await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(cards.length))
  if (edge !== null)
    await waitFor(() => expect(screen.queryAllByTestId('canvas-edge')).toHaveLength(1))
  return { pageId, alpha, beta, gamma, container }
}

const viewport = () => screen.getByTestId('canvas-viewport')
const MOUSE = { pointerId: 1, pointerType: 'mouse', button: 0 }

/** The camera's translation and zoom, as the world's transform holds them. */
function camera(): [tx: number, ty: number, k: number] {
  const [tx = 0, ty = 0, k = 1] = [
    ...screen.getByTestId('canvas-world').style.transform.matchAll(/-?\d+(?:\.\d+)?/g),
  ].map(Number)
  return [tx, ty, k]
}

/** The viewport pixel that shows world point (`x`, `y`), moved (`dx`, `dy`) screen pixels. */
function onScreen(x: number, y: number, dx = 0, dy = 0): { clientX: number; clientY: number } {
  const [tx, ty, k] = camera()
  return { clientX: x * k + tx + dx, clientY: y * k + ty + dy }
}

/** Click empty canvas at world point (`x`, `y`), `dy` screen pixels lower. */
function clickCanvas(x: number, y: number, dy = 0, init: object = {}): void {
  fireEvent.pointerDown(viewport(), { ...MOUSE, buttons: 1, ...onScreen(x, y, 0, dy), ...init })
  fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0, ...init })
}

/** Click the connector from Alpha to Beta, 3 px off its line, and give the canvas the focus. */
function selectConnector(): void {
  clickCanvas(320, 60, 3)
  act(() => viewport().focus())
}

function card(text: string): HTMLElement {
  const el = screen.queryAllByTestId('canvas-card').find((c) => c.textContent === text)
  if (!el) throw new Error(`no card "${text}"`)
  return el
}

function clickCard(text: string, init: object = {}): void {
  fireEvent.pointerDown(card(text), { ...MOUSE, buttons: 1, clientX: 1, clientY: 1, ...init })
  fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0, ...init })
}

const selectedCards = () =>
  screen
    .queryAllByTestId('canvas-card')
    .filter((c) => c.hasAttribute('data-selected'))
    .map((c) => c.textContent)

/** The connectors drawn selected, as `source>target`. */
const selectedEdges = () =>
  screen
    .queryAllByTestId('canvas-edge')
    .filter((el) => el.hasAttribute('data-selected'))
    .map((el) => `${el.dataset['edgeSource']}>${el.dataset['edgeTarget']}`)

const edgeEl = () => screen.getByTestId('canvas-edge')
const toolbar = () => screen.getByRole('toolbar', { name: t('canvas.connectorToolbarLabel') })
const radio = (name: string) => within(toolbar()).getByRole('radio', { name })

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

/** The `set_canvas_properties` calls sent so far. */
const canvasWrites = () =>
  vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'set_canvas_properties')

const undoStack = (pageId: string) => useUndoStore.getState().pages.get(pageId)?.undoStack ?? []

async function undo(pageId: string): Promise<void> {
  await act(async () => {
    await useUndoStore.getState().undo(pageId)
    // What the app's undo path does after an undo (`refreshAfterUndoRedo`).
    await getPageStore(pageId)?.getState().load()
  })
}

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

describe('CanvasView connector selection', () => {
  it('a click within 6 screen px of a connector selects it alone, and a card click takes it off', async () => {
    const { alpha, beta } = await openBoard()
    clickCard('Alpha')
    expect(selectedCards()).toEqual(['Alpha'])

    clickCanvas(320, 60, 5)

    expect(selectedEdges()).toEqual([`${alpha}>${beta}`])
    expect(selectedCards()).toEqual([])
    expect(toolbar()).toBeInTheDocument()

    clickCard('Gamma')
    expect(selectedEdges()).toEqual([])
    expect(selectedCards()).toEqual(['Gamma'])
    expect(screen.queryByRole('toolbar', { name: t('canvas.connectorToolbarLabel') })).toBeNull()
  })

  it('a click farther than 6 screen px is one on empty canvas, and clears the selection', async () => {
    await openBoard()
    selectConnector()
    expect(selectedEdges()).toHaveLength(1)

    clickCanvas(320, 60, 8)

    expect(selectedEdges()).toEqual([])
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('a finger’s tap reaches a connector from half a touch target off, where a mouse’s click is on empty canvas', async () => {
    const { alpha, beta } = await openBoard()
    const finger = { pointerId: 2, pointerType: 'touch', isPrimary: true }

    clickCanvas(320, 60, 20)
    expect(selectedEdges()).toEqual([])
    clickCanvas(320, 60, 20, finger)
    expect(selectedEdges()).toEqual([`${alpha}>${beta}`])

    // Too far from the first tap to be its second.
    clickCanvas(350, 60, 24, finger)
    expect(selectedEdges()).toEqual([])
  })

  it('the mouse over a connector, or its label, gets a hand and a thicker line, and a finger or a held button does not', async () => {
    await openBoard('{"label":"leads to"}')
    const hover = (el: Element, x: number, y: number, init: object = {}): void => {
      fireEvent.pointerMove(el, { ...MOUSE, buttons: 0, ...onScreen(x, y), ...init })
    }
    const marked = () => [
      viewport().hasAttribute('data-on-connector'),
      edgeEl().hasAttribute('data-hovered'),
    ]

    hover(viewport(), 320, 63)
    expect(marked()).toEqual([true, true])
    hover(viewport(), 320, 90)
    expect(marked()).toEqual([false, false])
    hover(screen.getByText('leads to'), 320, 60)
    expect(marked()).toEqual([true, true])
    hover(card('Alpha'), 100, 60)
    expect(marked()).toEqual([false, false])

    hover(viewport(), 320, 60, { pointerType: 'touch' })
    hover(viewport(), 320, 60, { buttons: 1 })
    expect(marked()).toEqual([false, false])
    hover(viewport(), 320, 60)
    fireEvent.pointerLeave(viewport(), MOUSE)
    expect(marked()).toEqual([false, false])
  })

  it('zoomed out, the reach is 6 screen px, not 6 world px', async () => {
    // Too wide for the viewport: the board opens fitted, below half size.
    const { alpha, beta } = await openBoard('{}', [
      ['Alpha', '[0,0,240,120]'],
      ['Beta', '[400,0,240,120]'],
      ['Far', '[2000,0,240,120]'],
    ])
    const [, , k] = camera()
    expect(k).toBeLessThan(0.5)

    // 7 screen px off is more than 6 / k world px off: empty canvas.
    clickCanvas(320, 60, 7)
    expect(selectedEdges()).toEqual([])
    // 5 screen px off is more than 6 world px, but within the reach.
    clickCanvas(320, 60, 5)
    expect(selectedEdges()).toEqual([`${alpha}>${beta}`])
  })

  it('a double-click on a connector adds no card, and one just out of its reach does', async () => {
    await openBoard()
    const creates = () =>
      vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'create_blocks_batch')

    fireEvent.doubleClick(viewport(), onScreen(320, 60, 0, 5))
    await landed()
    expect(creates()).toHaveLength(0)
    expect(screen.queryAllByTestId('canvas-card')).toHaveLength(3)

    fireEvent.doubleClick(viewport(), onScreen(320, 60, 0, 8))
    await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(4))
    expect(creates()).toHaveLength(1)
  })

  it('a Shift- or Ctrl-click never mixes a connector with cards: each kind replaces the other', async () => {
    const { alpha, beta } = await openBoard()
    clickCard('Alpha')

    clickCanvas(320, 60, 2, { shiftKey: true })
    expect(selectedEdges()).toEqual([`${alpha}>${beta}`])
    expect(selectedCards()).toEqual([])

    clickCard('Gamma', { ctrlKey: true })
    expect(selectedEdges()).toEqual([])
    expect(selectedCards()).toEqual(['Gamma'])
  })

  it('a press on a shown dot over a connector stays a dot press: its drag draws a connector and selects that one, its click adds a connected card', async () => {
    const { alpha, beta, gamma, pageId } = await openBoard()
    clickCard('Alpha')
    // Alpha's right dot sits 20 px out from its side, on the connector's first pixels.
    const dot = (): HTMLElement => {
      const el = screen
        .queryAllByTestId('canvas-connect-dot')
        .find((d) => d.dataset['dotFor'] === alpha && d.dataset['side'] === 'right')
      if (!el) throw new Error('no right dot on Alpha')
      return el
    }

    fireEvent.pointerDown(dot(), { ...MOUSE, buttons: 1, ...onScreen(260, 60) })
    fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, ...onScreen(120, 360) })
    fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0 })

    await waitFor(() =>
      expect(storedEdges(alpha)).toEqual({
        [`canvas_edge_${beta}`]: '{}',
        [`canvas_edge_${gamma}`]: '{}',
      }),
    )
    expect(selectedEdges()).toEqual([`${alpha}>${gamma}`])
    expect(selectedCards()).toEqual([])
    expect(undoStack(pageId)).toHaveLength(1)

    clickCard('Alpha')
    fireEvent.pointerDown(dot(), { ...MOUSE, buttons: 1, ...onScreen(260, 60) })
    fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0 })
    await waitFor(() => expect(Object.keys(storedEdges(alpha))).toHaveLength(3))
    expect(selectedEdges()).toEqual([])
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(2))
  })

  it('draws the selected connector with a ring whose width on screen does not follow the zoom', async () => {
    await openBoard()
    selectConnector()

    const line = edgeEl().querySelector('[data-part="line"]')
    const rings = [...edgeEl().querySelectorAll('[data-part="selection"]')]
    expect(rings).toHaveLength(2)
    for (const ring of rings) {
      expect(ring.getAttribute('d')).toBe(line?.getAttribute('d'))
      expect((ring as SVGElement).style.strokeWidth).toMatch(/var\(--canvas-zoom/)
    }

    // Followed when the line changes under it: arrowheads at both ends shorten it.
    fireEvent.click(radio(t('canvas.ends.both')))
    expect(line?.getAttribute('d')).toMatch(/^M252,60 /)
    for (const ring of rings) expect(ring.getAttribute('d')).toBe(line?.getAttribute('d'))
  })

  it('Esc lets go of the connector, and the toolbar goes with it', async () => {
    await openBoard()
    selectConnector()
    expect(toolbar()).toBeInTheDocument()

    fireEvent.keyDown(viewport(), { key: 'Escape' })

    expect(selectedEdges()).toEqual([])
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('a drop onto a card the source already runs to selects that connector and writes nothing', async () => {
    const { pageId, alpha, beta } = await openBoard('{"line":"dashed"}')
    clickCard('Alpha')
    const dot = screen
      .queryAllByTestId('canvas-connect-dot')
      .find((d) => d.dataset['dotFor'] === alpha && d.dataset['side'] === 'right')
    if (!dot) throw new Error('no right dot on Alpha')

    fireEvent.pointerDown(dot, { ...MOUSE, buttons: 1, ...onScreen(260, 60) })
    fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, ...onScreen(520, 60) })
    fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0 })

    expect(selectedEdges()).toEqual([`${alpha}>${beta}`])
    expect(selectedCards()).toEqual([])
    expect(radio(t('canvas.line.dashed'))).toHaveAttribute('aria-checked', 'true')
    await landed()
    expect(canvasWrites()).toHaveLength(0)
    expect(undoStack(pageId)).toHaveLength(0)
    expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{"line":"dashed"}' })
  })
})

describe('CanvasView connector toolbar', () => {
  it('shows the connector’s look, defaults checked', async () => {
    await openBoard()
    selectConnector()

    expect(radio(t('canvas.line.solid'))).toHaveAttribute('aria-checked', 'true')
    expect(radio(t('canvas.ends.end'))).toHaveAttribute('aria-checked', 'true')
    expect(within(toolbar()).getByRole('button', { name: t('canvas.clearColor') })).toBeDisabled()
    // Each choice names itself in a tooltip too.
    for (const name of [t('canvas.line.dotted'), t('canvas.ends.both'), t('tagList.color.blue')]) {
      expect(radio(name)).toHaveAttribute('data-slot', 'tooltip-trigger')
    }
  })

  it('each control writes the connector once, as one undo step, keeping the members it does not know', async () => {
    const { pageId, alpha, beta } = await openBoard('{"wobble":3}')
    const key = `canvas_edge_${beta}`
    selectConnector()

    const steps: ReadonlyArray<readonly [control: () => HTMLElement, stored: string]> = [
      [() => radio(t('canvas.line.dashed')), '{"wobble":3,"line":"dashed"}'],
      [() => radio(t('canvas.ends.both')), '{"wobble":3,"line":"dashed","ends":"both"}'],
      [
        () => radio(t('tagList.color.blue')),
        '{"wobble":3,"line":"dashed","ends":"both","color":"blue"}',
      ],
      [
        () => radio(t('canvas.line.dotted')),
        '{"wobble":3,"line":"dotted","ends":"both","color":"blue"}',
      ],
      [
        () => radio(t('canvas.ends.none')),
        '{"wobble":3,"line":"dotted","ends":"none","color":"blue"}',
      ],
      // Back to each default takes the member off.
      [() => radio(t('canvas.line.solid')), '{"wobble":3,"ends":"none","color":"blue"}'],
      [() => radio(t('canvas.ends.end')), '{"wobble":3,"color":"blue"}'],
      [
        () => within(toolbar()).getByRole('button', { name: t('canvas.clearColor') }),
        '{"wobble":3}',
      ],
    ]
    for (const [i, [control, stored]] of steps.entries()) {
      fireEvent.click(control())
      await waitFor(() => expect(storedEdges(alpha)).toEqual({ [key]: stored }))
      expect(canvasWrites()).toHaveLength(i + 1)
      expect(undoStack(pageId)).toHaveLength(i + 1)
    }
    expect(selectedEdges()).toEqual([`${alpha}>${beta}`])

    // Each step undoes alone.
    await undo(pageId)
    expect(storedEdges(alpha)).toEqual({ [key]: '{"wobble":3,"color":"blue"}' })
    await waitFor(() => expect(edgeEl().style.color).toBe('var(--accent-blue)'))
  })

  it('draws what it picks: the dash, the arrowheads and the colour', async () => {
    await openBoard()
    selectConnector()

    fireEvent.click(radio(t('canvas.line.dotted')))
    fireEvent.click(radio(t('canvas.ends.both')))
    fireEvent.click(radio(t('tagList.color.rose')))

    expect(edgeEl()).toHaveAttribute('data-line', 'dotted')
    expect(edgeEl()).toHaveAttribute('data-ends', 'both')
    expect(edgeEl().style.color).toBe('var(--accent-rose)')
    expect(edgeEl().querySelector('[data-part="line"]')).toHaveAttribute('stroke-dasharray', '2 5')
    expect(
      edgeEl().querySelector('[data-part="heads"]')?.getAttribute('d')?.match(/M/g),
    ).toHaveLength(2)

    fireEvent.click(radio(t('canvas.ends.none')))
    expect(edgeEl().querySelector('[data-part="heads"]')?.getAttribute('d')).toBe('')
  })

  it('a refused write puts the connector’s look back and says why', async () => {
    const { pageId, alpha, beta } = await openBoard()
    withBackend((cmd) =>
      cmd === 'set_canvas_properties'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )
    selectConnector()

    fireEvent.click(radio(t('canvas.line.dashed')))
    expect(edgeEl()).toHaveAttribute('data-line', 'dashed')

    await waitFor(() => expect(edgeEl()).toHaveAttribute('data-line', 'solid'))
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(
      t('canvas.connectorStyleFailed', { reason: 'disk full' }),
    )
    expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{}' })
    expect(undoStack(pageId)).toHaveLength(0)
    // Still selected, so the next pick needs no new click.
    expect(radio(t('canvas.line.solid'))).toHaveAttribute('aria-checked', 'true')
  })

  it('sits above both of the connector’s cards, clear of them, as over a selection of the two', async () => {
    await openBoard()
    selectConnector()
    const [x, y] = [...toolbar().style.transform.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number)
    const topLeft = onScreen(0, 0)

    // The test DOM gives the toolbar no size: its top left is the cards' box's, moved clear of
    // their tops by more than a connect dot's reach.
    expect(x).toBe(topLeft.clientX)
    expect(y).toBeLessThanOrEqual(topLeft.clientY - 32)
  })

  it('goes once the connector is no longer drawn, as when its target is deleted', async () => {
    const { pageId, beta } = await openBoard()
    selectConnector()
    expect(toolbar()).toBeInTheDocument()

    await act(async () => {
      await getPageStore(pageId)?.getState().removeMany([beta])
    })

    await waitFor(() => expect(screen.queryAllByTestId('canvas-edge')).toHaveLength(0))
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('Shift+F10 and the Menu key open no native menu over a selected connector', async () => {
    await openBoard()
    selectConnector()

    // `fireEvent` answers false for an event whose default was prevented.
    expect(fireEvent.keyDown(viewport(), { key: 'F10', shiftKey: true })).toBe(false)
    expect(fireEvent.keyDown(viewport(), { key: 'ContextMenu' })).toBe(false)
    expect(toolbar()).toBeInTheDocument()
  })

  it('passes axe with a connector selected', async () => {
    const { container } = await openBoard()
    selectConnector()
    expect(toolbar()).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('CanvasView connector delete', () => {
  it.each(['Delete', 'Backspace'])(
    '%s removes the selected connector as one undo step, and touches no card',
    async (key) => {
      const { pageId, alpha, beta } = await openBoard()
      selectConnector()

      fireEvent.keyDown(viewport(), { key })

      expect(screen.queryAllByTestId('canvas-edge')).toHaveLength(0)
      expect(screen.queryByRole('toolbar')).toBeNull()
      await waitFor(() => expect(storedEdges(alpha)).toEqual({}))
      expect(canvasWrites()).toHaveLength(1)
      expect(screen.queryAllByTestId('canvas-card')).toHaveLength(3)
      expect(undoStack(pageId)).toHaveLength(1)

      await undo(pageId)
      expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{}' })
      await waitFor(() => expect(screen.queryAllByTestId('canvas-edge')).toHaveLength(1))
    },
  )

  it('the toolbar’s Delete removes it too, and gives the canvas its keys', async () => {
    const { alpha } = await openBoard()
    selectConnector()

    fireEvent.click(within(toolbar()).getByRole('button', { name: t('canvas.deleteConnector') }))

    expect(screen.queryAllByTestId('canvas-edge')).toHaveLength(0)
    await waitFor(() => expect(storedEdges(alpha)).toEqual({}))
    expect(viewport()).toHaveFocus()
  })

  it('a refused delete brings the connector back and says why', async () => {
    const { pageId, alpha, beta } = await openBoard()
    withBackend((cmd) =>
      cmd === 'set_canvas_properties'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )
    selectConnector()

    fireEvent.keyDown(viewport(), { key: 'Delete' })
    expect(screen.queryAllByTestId('canvas-edge')).toHaveLength(0)

    await waitFor(() => expect(screen.queryAllByTestId('canvas-edge')).toHaveLength(1))
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(t('canvas.disconnectFailed', { reason: 'disk full' }))
    expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{}' })
    expect(undoStack(pageId)).toHaveLength(0)
  })
})

describe('CanvasView connector labels', () => {
  const field = () => screen.getByRole('textbox', { name: t('canvas.connectorLabelField') })
  const queryField = () => screen.queryByRole('textbox', { name: t('canvas.connectorLabelField') })
  const chips = () => screen.queryAllByTestId('canvas-edge-label')
  const labelButton = () =>
    within(toolbar()).getByRole('button', { name: t('canvas.labelConnector') })

  /** Double-click the connector from Alpha to Beta, 3 px off its line, as a mouse does. */
  function doubleClickConnector(): void {
    clickCanvas(320, 60, 3)
    clickCanvas(320, 60, 3)
    fireEvent.doubleClick(viewport(), onScreen(320, 60, 0, 3))
  }

  it('a double-click on a connector opens its label field and adds no card; Enter writes the trimmed label as one undo step', async () => {
    const { pageId, alpha, beta } = await openBoard('{"line":"dashed"}')
    doubleClickConnector()

    expect(field()).toHaveFocus()
    expect(field()).toHaveAttribute('maxlength', '200')
    fireEvent.change(field(), { target: { value: '  causes  ' } })
    fireEvent.keyDown(field(), { key: 'Enter' })

    expect(queryField()).toBeNull()
    expect(viewport()).toHaveFocus()
    await waitFor(() =>
      expect(storedEdges(alpha)).toEqual({
        [`canvas_edge_${beta}`]: '{"line":"dashed","label":"causes"}',
      }),
    )
    expect(canvasWrites()).toHaveLength(1)
    expect(undoStack(pageId)).toHaveLength(1)
    expect(screen.queryAllByTestId('canvas-card')).toHaveLength(3)
    expect(
      vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'create_blocks_batch'),
    ).toHaveLength(0)
    expect(chips().map((c) => c.textContent)).toEqual(['causes'])

    await undo(pageId)
    expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{"line":"dashed"}' })
    await waitFor(() => expect(chips()).toHaveLength(0))
  })

  it('draws the label at the connector’s midpoint, and follows a card that moves', async () => {
    const { alpha, beta } = await openBoard('{"label":"causes"}')
    const [chip] = chips()
    // Alpha's right side is at (240, 60) and the line ends at the arrowhead's base, 12 px before
    // Beta's left side at (400, 60): the curve is straight and its middle is halfway.
    expect(chip?.parentElement?.style.transform).toBe('translate(314px, 60px)')

    clickCard('Beta')
    fireEvent.keyDown(viewport(), { key: 'ArrowRight', shiftKey: true })
    fireEvent.keyUp(viewport(), { key: 'ArrowRight' })

    expect(chip?.parentElement?.style.transform).toBe('translate(339px, 60px)')
    await waitFor(() =>
      expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{"label":"causes"}' }),
    )
  })

  it('the toolbar’s Label opens the same field holding the label, and an empty label removes it', async () => {
    const { pageId, alpha, beta } = await openBoard('{"line":"dashed","label":"causes"}')
    selectConnector()

    fireEvent.click(labelButton())

    expect(field()).toHaveFocus()
    expect(field()).toHaveValue('causes')
    // The toolbar steps aside while the field is open.
    expect(screen.queryByRole('toolbar')).toBeNull()
    fireEvent.change(field(), { target: { value: '   ' } })
    fireEvent.keyDown(field(), { key: 'Enter' })

    await waitFor(() =>
      expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{"line":"dashed"}' }),
    )
    expect(chips()).toHaveLength(0)
    expect(undoStack(pageId)).toHaveLength(1)
    expect(toolbar()).toBeInTheDocument()
    expect(viewport()).toHaveFocus()
  })

  it('a blur writes the label; Esc closes the field writing nothing, as does Enter on an unchanged label', async () => {
    const { alpha, beta } = await openBoard('{"label":"causes"}')
    const key = `canvas_edge_${beta}`

    doubleClickConnector()
    fireEvent.change(field(), { target: { value: 'prevents' } })
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(queryField()).toBeNull()
    expect(viewport()).toHaveFocus()

    doubleClickConnector()
    fireEvent.keyDown(field(), { key: 'Enter' })
    await landed()
    expect(canvasWrites()).toHaveLength(0)
    expect(storedEdges(alpha)).toEqual({ [key]: '{"label":"causes"}' })

    doubleClickConnector()
    fireEvent.change(field(), { target: { value: 'leads to' } })
    act(() => field().blur())
    expect(queryField()).toBeNull()
    await waitFor(() => expect(storedEdges(alpha)).toEqual({ [key]: '{"label":"leads to"}' }))
    expect(canvasWrites()).toHaveLength(1)
  })

  it('a blur writes the label and leaves the focus where it went', async () => {
    const { alpha, beta } = await openBoard()
    doubleClickConnector()
    fireEvent.change(field(), { target: { value: 'causes' } })

    // As a click outside the canvas: the focus leaves for the page, and the canvas does not take
    // it back.
    act(() => field().blur())

    expect(queryField()).toBeNull()
    expect(document.body).toHaveFocus()
    await waitFor(() =>
      expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{"label":"causes"}' }),
    )
  })

  it('Enter or Esc confirming an IME candidate leaves the field open and writes nothing', async () => {
    await openBoard()
    doubleClickConnector()
    fireEvent.change(field(), { target: { value: '原因' } })

    fireEvent.keyDown(field(), { key: 'Enter', isComposing: true })
    fireEvent.keyDown(field(), { key: 'Escape', isComposing: true })
    await landed()

    expect(field()).toHaveFocus()
    expect(field()).toHaveValue('原因')
    expect(canvasWrites()).toHaveLength(0)
  })

  it('WebKit IME-confirm Enter (compositionend first, keyCode 229) leaves the field open and writes nothing', async () => {
    await openBoard()
    doubleClickConnector()
    fireEvent.change(field(), { target: { value: '原因' } })

    fireEvent.keyDown(field(), { key: 'Enter', keyCode: 229, isComposing: false })
    await landed()

    expect(field()).toHaveFocus()
    expect(field()).toHaveValue('原因')
    expect(canvasWrites()).toHaveLength(0)
  })

  it('a press and drag in the open field neither draws a marquee nor lets go of the connector', async () => {
    const { alpha, beta } = await openBoard()
    doubleClickConnector()

    // Off the line, as a press near the field's edge lands.
    fireEvent.pointerDown(field(), { ...MOUSE, buttons: 1, ...onScreen(320, 60, 0, 12) })
    fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, ...onScreen(320, 60, 80, 80) })
    expect(screen.getByTestId('canvas-marquee')).not.toBeVisible()
    fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0 })

    expect(selectedEdges()).toEqual([`${alpha}>${beta}`])
    expect(field()).toBeInTheDocument()
  })

  it('the field closes when its connector goes, and does not come back with it', async () => {
    const { pageId, alpha, beta, gamma } = await openBoard()
    const reload = () =>
      act(async () => {
        await getPageStore(pageId)?.getState().load()
      })
    setText(alpha, `canvas_edge_${gamma}`, '{}')
    await reload()
    await waitFor(() => expect(screen.queryAllByTestId('canvas-edge')).toHaveLength(2))
    doubleClickConnector()
    expect(field()).toHaveFocus()

    // Another device deletes it.
    dispatch('delete_property', { blockId: alpha, key: `canvas_edge_${beta}` })
    await reload()

    await waitFor(() => expect(screen.queryAllByTestId('canvas-edge')).toHaveLength(1))
    expect(queryField()).toBeNull()
    expect(viewport()).toHaveFocus()
    // Alpha → Gamma runs down from (120, 120): its toolbar shows.
    clickCanvas(120, 200)
    expect(selectedEdges()).toEqual([`${alpha}>${gamma}`])
    expect(toolbar()).toBeInTheDocument()

    setText(alpha, `canvas_edge_${beta}`, '{}')
    await reload()
    await waitFor(() => expect(screen.queryAllByTestId('canvas-edge')).toHaveLength(2))
    expect(queryField()).toBeNull()
    expect(viewport()).toHaveFocus()
  })

  it.each(['Delete', 'Backspace', 'n'])(
    '%s typed in the open field neither deletes the connector nor adds a card',
    async (key) => {
      const { alpha, beta } = await openBoard()
      doubleClickConnector()

      fireEvent.keyDown(field(), { key })
      await landed()

      expect(screen.queryAllByTestId('canvas-edge')).toHaveLength(1)
      expect(screen.queryAllByTestId('canvas-card')).toHaveLength(3)
      expect(field()).toBeInTheDocument()
      expect(canvasWrites()).toHaveLength(0)
      expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{}' })
    },
  )

  it('a click on a label selects its connector, and a double-click on it opens the field', async () => {
    const { alpha, beta } = await openBoard('{"label":"causes"}')
    const [chip] = chips()
    if (!chip) throw new Error('no label')

    // Far from the line in the world: the label, not the reach, finds the connector.
    fireEvent.pointerDown(chip, { ...MOUSE, buttons: 1, ...onScreen(320, 60, 0, 40) })
    fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0 })
    expect(selectedEdges()).toEqual([`${alpha}>${beta}`])

    fireEvent.doubleClick(chip)
    expect(field()).toHaveValue('causes')
  })

  it('a refused write puts the label back and says why', async () => {
    const { pageId, alpha, beta } = await openBoard('{"label":"causes"}')
    withBackend((cmd) =>
      cmd === 'set_canvas_properties'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )
    doubleClickConnector()
    fireEvent.change(field(), { target: { value: 'prevents' } })
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(chips().map((c) => c.textContent)).toEqual(['prevents'])

    await waitFor(() => expect(chips().map((c) => c.textContent)).toEqual(['causes']))
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(
      t('canvas.connectorLabelFailed', { reason: 'disk full' }),
    )
    expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{"label":"causes"}' })
    expect(undoStack(pageId)).toHaveLength(0)
  })

  it('zoomed far out the labels hide, and the field the toolbar opens still shows', async () => {
    // Cards 5,000 px apart: the board fits at about 17 %, the far tier.
    await openBoard('{"label":"causes"}', [
      ['Alpha', '[0,0,240,120]'],
      ['Beta', '[400,0,240,120]'],
      ['Far', '[5000,0,240,120]'],
    ])
    expect(screen.queryAllByTestId('canvas-card-title')).toHaveLength(3)
    expect(chips()).toHaveLength(0)

    clickCanvas(320, 60, 1)
    fireEvent.click(labelButton())
    expect(field()).toHaveValue('causes')
  })

  it('a finger’s tap selects a connector, whose Label opens the field: the double-click sent after its taps opens none', async () => {
    const { alpha, beta } = await openBoard()
    const touch = { pointerId: 2, pointerType: 'touch', button: 0, isPrimary: true }
    fireEvent.pointerDown(viewport(), { ...touch, buttons: 1, ...onScreen(320, 60, 0, 3) })
    fireEvent.pointerUp(viewport(), touch)
    fireEvent.doubleClick(viewport(), onScreen(320, 60, 0, 3))

    expect(selectedEdges()).toEqual([`${alpha}>${beta}`])
    expect(queryField()).toBeNull()
    fireEvent.click(labelButton())
    expect(field()).toBeInTheDocument()
  })

  it('passes axe with the label field open', async () => {
    const { container } = await openBoard('{"label":"causes"}')
    selectConnector()
    fireEvent.click(labelButton())
    expect(field()).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })
})
