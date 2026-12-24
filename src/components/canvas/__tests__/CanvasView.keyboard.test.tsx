/**
 * CanvasView from the keyboard and a screen reader: Tab and Shift+Tab walk the cards in
 * reading order and leave the canvas past either end; each card is named by its first line and
 * says whether it is selected; and a change of the selection, the end of a move, nudge or resize,
 * and a delete, of cards or of a connector, are announced once. Over the mock backend; the
 * fixtures size the viewport, so a board that fits opens at 100 %.
 * `e2e/canvas-keyboard.spec.ts` runs Tab, the names and a delete on the real backend.
 */

import {
  act,
  fireEvent,
  isInaccessible,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  SCOPE,
  seedCanvas,
  seedPlainPage,
  setText,
  sizeCanvasViewport,
  withBackend,
} from '@/components/canvas/__tests__/canvas-fixtures'
import { CanvasView } from '@/components/canvas/CanvasView'
import { setActiveEditor } from '@/editor/active-editor'
import { announce } from '@/lib/announcer'
import type { PropertyRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { useBlockStore } from '@/stores/blocks'
import { PageBlockStoreProvider } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))

type Seed = ReadonlyArray<readonly [text: string, rect: string]>

/**
 * By default, in sibling order, Gamma at (0, 300), Alpha at (0, 0) and Beta at (400, 0), each
 * 240 × 120: Alpha, Beta, Gamma in reading order.
 */
async function openBoard(
  cards: Seed = [
    ['Gamma', '[0,300,240,120]'],
    ['Alpha', '[0,0,240,120]'],
    ['Beta', '[400,0,240,120]'],
  ],
  edge?: readonly [from: number, to: number],
): Promise<{ ids: string[]; container: HTMLElement }> {
  const { pageId, ids } = seedCanvas(cards)
  if (edge) setText(ids[edge[0]] ?? '', `canvas_edge_${ids[edge[1]] ?? ''}`, '{}')
  const { container } = render(
    <PageBlockStoreProvider pageId={pageId}>
      <CanvasView pageId={pageId} pageTitle="Board" />
    </PageBlockStoreProvider>,
  )
  await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(cards.length))
  if (edge) await waitFor(() => expect(screen.queryAllByTestId('canvas-edge')).toHaveLength(1))
  act(() => viewport().focus())
  return { ids, container }
}

const viewport = () => screen.getByTestId('canvas-viewport')
const MOUSE = { pointerId: 1, pointerType: 'mouse', button: 0 }

/** The names of the cards the tree says are selected. */
const selectedNames = () =>
  screen.queryAllByRole('treeitem', { selected: true }).map((el) => el.getAttribute('aria-label'))

function card(name: string): HTMLElement {
  return screen.getByRole('treeitem', { name })
}

/** Press Tab, or with `shift` Shift+Tab, on the canvas; true when the browser may act on it. */
const tab = (shift = false, init: object = {}): boolean =>
  fireEvent.keyDown(viewport(), { key: 'Tab', code: 'Tab', shiftKey: shift, ...init })

/** The camera's translation and zoom, as the world's transform holds them. */
function camera(): [tx: number, ty: number, k: number] {
  const [tx = 0, ty = 0, k = 1] = [
    ...screen.getByTestId('canvas-world').style.transform.matchAll(/-?\d+(?:\.\d+)?/g),
  ].map(Number)
  return [tx, ty, k]
}

function onScreen(x: number, y: number): { clientX: number; clientY: number } {
  const [tx, ty, k] = camera()
  return { clientX: x * k + tx, clientY: y * k + ty }
}

function press(el: Element, at: { clientX: number; clientY: number }, init: object = {}): void {
  fireEvent.pointerDown(el, { ...MOUSE, buttons: 1, ...at, ...init })
}

function moveTo(at: { clientX: number; clientY: number }): void {
  fireEvent.pointerMove(viewport(), { ...MOUSE, buttons: 1, ...at })
}

function release(): void {
  fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0 })
}

function click(el: Element, init: object = {}): void {
  press(el, { clientX: 1, clientY: 1 }, init)
  release()
}

const said = () => vi.mocked(announce).mock.calls.map(([message]) => message)

let restoreViewport = (): void => {}

beforeEach(() => {
  vi.clearAllMocks()
  restoreViewport = sizeCanvasViewport()
  seedBlocks()
  useResolveStore.setState({ cache: new Map(), version: 0 })
  useSpaceStore.setState({ currentSpaceId: SCOPE.space_id })
  useUndoStore.setState({ pages: new Map() })
  // The editor a test opened is the app's: the next test starts with none.
  useBlockStore.setState({ focusedBlockId: null })
  setActiveEditor(null)
  withBackend()
})

afterEach(() => restoreViewport())

describe('CanvasView Tab and Shift+Tab', () => {
  it('walk the cards in reading order, not sibling order, and past either end leave the canvas', async () => {
    await openBoard()

    expect(tab()).toBe(false)
    expect(selectedNames()).toEqual(['Alpha'])
    expect(tab()).toBe(false)
    expect(selectedNames()).toEqual(['Beta'])
    expect(tab()).toBe(false)
    expect(selectedNames()).toEqual(['Gamma'])
    // No keyboard trap: on the last card Tab is the browser's, which moves the focus on.
    expect(tab()).toBe(true)
    expect(selectedNames()).toEqual(['Gamma'])

    expect(tab(true)).toBe(false)
    expect(selectedNames()).toEqual(['Beta'])
    expect(tab(true)).toBe(false)
    expect(selectedNames()).toEqual(['Alpha'])
    expect(tab(true)).toBe(true)
    expect(selectedNames()).toEqual(['Alpha'])
  })

  it('Shift+Tab reported as Unidentified, as WebKitGTK sends it, still goes back', async () => {
    await openBoard()
    tab()
    tab()
    expect(selectedNames()).toEqual(['Beta'])

    expect(
      fireEvent.keyDown(viewport(), { key: 'Unidentified', code: 'Tab', shiftKey: true }),
    ).toBe(false)
    expect(selectedNames()).toEqual(['Alpha'])
  })

  it('with nothing selected, Shift+Tab selects the last card; from several, Tab goes past them', async () => {
    await openBoard()
    tab(true)
    expect(selectedNames()).toEqual(['Gamma'])

    click(card('Alpha'))
    click(card('Beta'), { shiftKey: true })
    // Shift+Tab from Alpha and Beta goes before Alpha, the first: out of the canvas.
    expect(tab(true)).toBe(true)
    expect(selectedNames()).toEqual(['Alpha', 'Beta'])
    expect(tab()).toBe(false)
    expect(selectedNames()).toEqual(['Gamma'])
  })

  it('with a connector selected, Tab selects the card after its source', async () => {
    // A connector from Alpha to Beta, along y = 60 from x = 240 to 400.
    await openBoard(undefined, [1, 2])
    press(viewport(), onScreen(320, 63))
    release()
    expect(screen.getByTestId('canvas-edge')).toHaveAttribute('data-selected')

    tab()
    expect(selectedNames()).toEqual(['Beta'])
    expect(screen.getByTestId('canvas-edge')).not.toHaveAttribute('data-selected')
  })

  it('brings the card it selects into view', async () => {
    // Fitted to show both, the board opens far out; Tab to the far card centres it at 100 %.
    await openBoard([
      ['Near', '[0,0,240,120]'],
      ['Far away', '[6000,0,240,120]'],
    ])
    expect(camera()[2]).toBeLessThan(0.45)
    tab()
    tab()
    expect(selectedNames()).toEqual(['Far away'])
    expect(camera()).toEqual([500 - 6120, 300 - 60, 1])
  })

  it('Shift+Tab on a link in a card moves the focus, and leaves the selection alone', async () => {
    await openBoard([
      ['Alpha', '[0,0,240,120]'],
      [`See [[${seedPlainPage('Linked')}]]`, '[400,0,240,120]'],
    ])
    tab()
    tab()
    const chip = screen.getByTestId('block-link-chip')
    act(() => chip.focus())

    expect(fireEvent.keyDown(chip, { key: 'Tab', code: 'Tab', shiftKey: true })).toBe(true)
    expect(screen.getByRole('treeitem', { selected: true })).toContainElement(chip)
  })

  it('in the open editor Tab is the editor’s', async () => {
    await openBoard()
    tab()
    fireEvent.keyDown(viewport(), { key: 'Enter' })
    const dom = await waitFor(() => {
      const el = card('Alpha').querySelector<HTMLElement>('.ProseMirror')
      expect(el).not.toBeNull()
      expect(document.activeElement).toBe(el)
      return el as HTMLElement
    })
    expect(card('Alpha')).toHaveAttribute('data-editing')

    fireEvent.keyDown(dom, { key: 'Tab', code: 'Tab' })

    expect(selectedNames()).toEqual(['Alpha'])
    expect(card('Alpha')).toHaveAttribute('data-editing')
  })
})

describe('CanvasView cards to a screen reader', () => {
  it('each card is named by its first line and says whether it is selected', async () => {
    const { container } = await openBoard([
      ['First line\nsecond line', '[0,0,240,120]'],
      ['', '[400,0,240,120]'],
    ])
    const [first, empty] = screen.getAllByRole('treeitem')
    expect(first).toHaveAccessibleName('First line')
    expect(empty).toHaveAccessibleName(t('canvas.emptyCard'))
    expect(first).toHaveAttribute('aria-selected', 'false')
    // Its description is read with it, and not again on its own in the tree.
    const description = t('canvas.cardDescription', {
      count: 0,
      shape: t('canvas.shape.rectangle'),
      color: t('canvas.colorNone'),
    })
    expect(first).toHaveAccessibleDescription(description)
    for (const el of screen.getAllByText(description)) expect(isInaccessible(el)).toBe(true)

    click(card('First line'))

    expect(card('First line')).toHaveAttribute('aria-selected', 'true')
    expect(card(t('canvas.emptyCard'))).toHaveAttribute('aria-selected', 'false')
    expect(screen.getByRole('tree')).toHaveAttribute('aria-multiselectable', 'true')
    // The canvas keeps the focus and points at the selected card.
    expect(viewport()).toHaveAttribute('aria-activedescendant', card('First line').id)
    expect(await axe(container)).toHaveNoViolations()

    click(card(t('canvas.emptyCard')), { shiftKey: true })
    expect(viewport()).not.toHaveAttribute('aria-activedescendant')
  })
})

describe('CanvasView announcements', () => {
  it('a change of the selection is said once, by key or by click, and an unchanged one not at all', async () => {
    await openBoard()

    tab()
    expect(said()).toEqual([t('canvas.cardSelected', { name: 'Alpha' })])
    click(card('Alpha'))
    expect(said()).toHaveLength(1)
    click(card('Beta'), { shiftKey: true })
    fireEvent.keyDown(viewport(), { key: 'a', ctrlKey: true })
    fireEvent.keyDown(viewport(), { key: 'Escape' })
    fireEvent.keyDown(viewport(), { key: 'Escape' })
    click(card('Gamma'))
    click(viewport())

    expect(said()).toEqual([
      t('canvas.cardSelected', { name: 'Alpha' }),
      t('canvas.cardsSelected', { count: 2 }),
      t('canvas.cardsSelected', { count: 3 }),
      t('announce.selectionCleared'),
      t('canvas.cardSelected', { name: 'Gamma' }),
      t('announce.selectionCleared'),
    ])
  })

  it('a marquee says what it selected once it ends, not as it is drawn', async () => {
    await openBoard()
    press(viewport(), onScreen(-50, -50))
    moveTo(onScreen(100, 60))
    moveTo(onScreen(410, 60))
    expect(said()).toEqual([])

    release()

    expect(said()).toEqual([t('canvas.cardsSelected', { count: 2 })])
  })

  it('a drag is said once it lands, not per frame, and a held nudge once', async () => {
    await openBoard()
    press(card('Alpha'), { clientX: 300, clientY: 200 })
    for (const dx of [20, 40, 60]) moveTo({ clientX: 300 + dx, clientY: 200 })
    expect(said()).toEqual([])
    release()
    await waitFor(() => expect(said()).toEqual([t('canvas.cardsMoved', { count: 1 })]))

    vi.mocked(announce).mockClear()
    for (let i = 0; i < 4; i++) fireEvent.keyDown(viewport(), { key: 'ArrowDown', repeat: i > 0 })
    fireEvent.keyUp(viewport(), { key: 'ArrowDown' })
    await waitFor(() => expect(said()).toEqual([t('canvas.cardsMoved', { count: 1 })]))
  })

  it('a move whose write is refused is not said: the cards went back', async () => {
    await openBoard()
    withBackend((cmd) =>
      cmd === 'set_canvas_properties'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )
    tab()
    vi.mocked(announce).mockClear()
    fireEvent.keyDown(viewport(), { key: 'ArrowDown' })
    fireEvent.keyUp(viewport(), { key: 'ArrowDown' })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(card('Alpha').style.transform).toBe('translate(0px, 0px)')
    expect(said()).toEqual([])
  })

  it('a refused delete is not said: the cards are still there', async () => {
    await openBoard()
    withBackend((cmd) =>
      cmd === 'delete_blocks_by_ids'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )
    tab()
    vi.mocked(announce).mockClear()

    fireEvent.keyDown(viewport(), { key: 'Delete' })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(screen.getAllByRole('treeitem')).toHaveLength(3)
    expect(said()).toEqual([])
  })

  it('a resize is said when it ends, and a delete with how many cards went', async () => {
    await openBoard()
    tab()
    vi.mocked(announce).mockClear()
    fireEvent.keyDown(viewport(), { key: 'ArrowRight', altKey: true, shiftKey: true })
    fireEvent.keyDown(viewport(), { key: 'ArrowRight', altKey: true, shiftKey: true, repeat: true })
    fireEvent.keyUp(viewport(), { key: 'ArrowRight', altKey: true, shiftKey: true })
    await waitFor(() => expect(said()).toEqual([t('canvas.cardResized', { name: 'Alpha' })]))

    click(card('Beta'), { shiftKey: true })
    vi.mocked(announce).mockClear()
    fireEvent.keyDown(viewport(), { key: 'Delete' })
    await waitFor(() => expect(screen.queryAllByRole('treeitem')).toHaveLength(1))
    await waitFor(() => expect(said()).toEqual([t('canvas.cardsDeleted', { count: 2 })]))
  })

  it('a connector is said by its two cards when selected and when deleted', async () => {
    await openBoard(undefined, [1, 2])
    press(viewport(), onScreen(320, 63))
    release()
    expect(said()).toEqual([t('canvas.connectorSelected', { source: 'Alpha', target: 'Beta' })])

    fireEvent.keyDown(viewport(), { key: 'Delete' })

    await waitFor(() => expect(screen.queryAllByTestId('canvas-edge')).toHaveLength(0))
    await waitFor(() =>
      expect(said()).toEqual([
        t('canvas.connectorSelected', { source: 'Alpha', target: 'Beta' }),
        t('canvas.connectorDeleted', { source: 'Alpha', target: 'Beta' }),
      ]),
    )
  })

  it('a drop onto a card the source already runs to says the connector it selects', async () => {
    const { ids } = await openBoard(undefined, [1, 2])
    click(card('Alpha'))
    const dot = screen
      .queryAllByTestId('canvas-connect-dot')
      .find((d) => d.dataset['dotFor'] === ids[1] && d.dataset['side'] === 'right')
    if (!dot) throw new Error('no right dot on Alpha')
    vi.mocked(announce).mockClear()

    press(dot, onScreen(260, 60))
    moveTo(onScreen(520, 60))
    release()

    expect(said()).toEqual([t('canvas.connectorSelected', { source: 'Alpha', target: 'Beta' })])
  })
})

/** Alt+F10 on the canvas; true when the browser may act on it. */
const altF10 = (): boolean => fireEvent.keyDown(viewport(), { key: 'F10', altKey: true })

/** The text property `key` the mock backend holds for a block, or null. */
function stored(blockId: string, key: string): string | null {
  const rows = dispatch('get_batch_properties', { blockIds: [blockId] }) as Record<
    string,
    PropertyRow[]
  >
  return rows[blockId]?.find((row) => row.key === key)?.value_text ?? null
}

describe('CanvasView Alt+F10 and F6', () => {
  it('moves the focus into the selected card’s toolbar, which acts on that card; Escape gives it back', async () => {
    const { ids } = await openBoard()
    const [gamma = '', alpha = '', beta = ''] = ids
    tab()
    tab()
    expect(selectedNames()).toEqual(['Beta'])

    expect(altF10()).toBe(false)

    const toolbar = screen.getByRole('toolbar', { name: t('canvas.toolbarLabel') })
    const rectangle = within(toolbar).getByRole('radio', { name: t('canvas.shape.rectangle') })
    expect(document.activeElement).toBe(rectangle)
    fireEvent.click(within(toolbar).getByRole('radio', { name: t('canvas.shape.ellipse') }))
    await waitFor(() => expect(stored(beta, 'canvas_shape')).toBe('ellipse'))
    expect([stored(alpha, 'canvas_shape'), stored(gamma, 'canvas_shape')]).toEqual([null, null])

    fireEvent.keyDown(document.activeElement ?? toolbar, { key: 'Escape' })
    expect(document.activeElement).toBe(viewport())
    expect(selectedNames()).toEqual(['Beta'])
  })

  it('Shift+F10 there opens the card’s menu', async () => {
    await openBoard()
    tab()
    altF10()
    const { activeElement } = document
    expect(fireEvent.keyDown(activeElement as Element, { key: 'F10', shiftKey: true })).toBe(false)
    expect(await screen.findByRole('dialog', { name: t('canvas.moreActions') })).toBeVisible()
  })

  it('moves the focus into the selected connector’s toolbar, and Escape gives it back', async () => {
    const { ids } = await openBoard(undefined, [1, 2])
    const [, alpha = '', beta = ''] = ids
    press(viewport(), onScreen(320, 63))
    release()

    expect(altF10()).toBe(false)

    const toolbar = screen.getByRole('toolbar', { name: t('canvas.connectorToolbarLabel') })
    expect(document.activeElement).toBe(
      within(toolbar).getByRole('radio', { name: t('canvas.line.solid') }),
    )
    fireEvent.click(within(toolbar).getByRole('radio', { name: t('canvas.line.dashed') }))
    await waitFor(() => expect(stored(alpha, `canvas_edge_${beta}`)).toContain('dashed'))

    fireEvent.keyDown(document.activeElement ?? toolbar, { key: 'Escape' })
    expect(document.activeElement).toBe(viewport())
    expect(screen.getByTestId('canvas-edge')).toHaveAttribute('data-selected')
  })

  it('F6 does as Alt+F10 does, which a desktop may keep for itself', async () => {
    await openBoard()
    tab()
    tab()

    expect(fireEvent.keyDown(viewport(), { key: 'F6' })).toBe(false)

    const toolbar = screen.getByRole('toolbar', { name: t('canvas.toolbarLabel') })
    expect(document.activeElement).toBe(
      within(toolbar).getByRole('radio', { name: t('canvas.shape.rectangle') }),
    )
  })

  it('a toolbar that takes no focus, as while it hides in a drag, leaves the key alone', async () => {
    await openBoard()
    tab()
    const focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(() => {})
    try {
      expect(fireEvent.keyDown(viewport(), { key: 'F6' })).toBe(true)
      expect(document.activeElement).toBe(viewport())
    } finally {
      focus.mockRestore()
    }
  })

  it('with nothing selected, does nothing', async () => {
    await openBoard()

    expect(altF10()).toBe(true)

    expect(document.activeElement).toBe(viewport())
    expect(screen.queryByRole('toolbar')).toBeNull()
  })
})
