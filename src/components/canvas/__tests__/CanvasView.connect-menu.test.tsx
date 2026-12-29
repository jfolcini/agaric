/**
 * CanvasView's keyboard twins of the side dot and of a click on a connector: *Connect to…*
 * in a single card's `⋯` menu, a searchable list of the page's other cards whose choice stores a
 * connector through the dot's own write, and *Connections*, which lists the card's connectors in
 * and out and selects the one chosen. Over the mock backend; `e2e/canvas-keyboard.spec.ts` runs
 * the same from the keyboard alone on the real backend.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  SCOPE,
  seedBlock,
  seedCanvas,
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

interface Board {
  pageId: string
  alpha: string
  beta: string
  gamma: string
  container: HTMLElement
}

/**
 * In sibling order Gamma at (0, 300), Beta at (400, 0) and Alpha at (0, 0), each 240 × 120:
 * Alpha, Beta, Gamma in reading order. `before` seeds more, given their ids by text.
 */
async function openBoard(
  before: (ids: { alpha: string; beta: string; gamma: string }) => void = () => {},
  edges = 0,
): Promise<Board> {
  const { pageId, ids } = seedCanvas([
    ['Gamma', '[0,300,240,120]'],
    ['Beta', '[400,0,240,120]'],
    ['Alpha', '[0,0,240,120]'],
  ])
  const [gamma = '', beta = '', alpha = ''] = ids
  before({ alpha, beta, gamma })
  const { container } = render(
    <PageBlockStoreProvider pageId={pageId}>
      <CanvasView pageId={pageId} pageTitle="Board" />
    </PageBlockStoreProvider>,
  )
  await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(3))
  await waitFor(() => expect(screen.queryAllByTestId('canvas-edge')).toHaveLength(edges))
  act(() => viewport().focus())
  return { pageId, alpha, beta, gamma, container }
}

const viewport = () => screen.getByTestId('canvas-viewport')
const menu = () => screen.getByRole('dialog', { name: t('canvas.moreActions') })
const queryMenu = () => screen.queryByRole('dialog', { name: t('canvas.moreActions') })
const options = () =>
  within(menu())
    .queryAllByRole('option')
    .map((o) => o.textContent)
const selectedNames = () =>
  screen.queryAllByRole('treeitem', { selected: true }).map((el) => el.getAttribute('aria-label'))

/** Tab to the card named `name`, from nothing selected, and open its menu with Shift+F10. */
function openMenuOn(name: string): void {
  for (let i = 0; i < 3 && selectedNames()[0] !== name; i++) {
    fireEvent.keyDown(viewport(), { key: 'Tab', code: 'Tab' })
  }
  expect(selectedNames()).toEqual([name])
  fireEvent.keyDown(viewport(), { key: 'F10', shiftKey: true })
}

/** Choose the menu's `row`. */
function chooseRow(row: string): void {
  fireEvent.click(within(menu()).getByRole('button', { name: row }))
}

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

/** Every connector drawn, as `source>target`, and whether it is selected. */
const drawn = () =>
  screen
    .queryAllByTestId('canvas-edge')
    .map(
      (el) =>
        `${el.dataset['edgeSource']}>${el.dataset['edgeTarget']}${el.hasAttribute('data-selected') ? ' (selected)' : ''}`,
    )

const undoStack = (pageId: string) => useUndoStore.getState().pages.get(pageId)?.undoStack ?? []
const said = () => vi.mocked(announce).mock.calls.map(([message]) => message)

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
  useBlockStore.setState({ focusedBlockId: null })
  setActiveEditor(null)
  withBackend()
})

afterEach(() => restoreViewport())

describe('CanvasView Connect to…', () => {
  it('sits after Edit text, lists the other cards in reading order, and typing narrows them', async () => {
    const { container } = await openBoard()
    openMenuOn('Alpha')
    expect(
      within(menu())
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([
      t('canvas.editText'),
      t('contextMenu.insertEmoji'),
      t('canvas.connectTo'),
      t('canvas.connections'),
      t('palette.actionCopyBlockLink'),
      t('action.delete'),
    ])

    chooseRow(t('canvas.connectTo'))

    const search = within(menu()).getByRole('combobox', { name: t('canvas.searchCards') })
    await waitFor(() => expect(document.activeElement).toBe(search))
    expect(options()).toEqual(['Beta', 'Gamma'])
    expect(await axe(container)).toHaveNoViolations()
    expect(await axe(menu())).toHaveNoViolations()

    fireEvent.change(search, { target: { value: 'mma' } })
    await waitFor(() => expect(options()).toEqual(['Gamma']))
    fireEvent.change(search, { target: { value: 'zzz' } })
    await waitFor(() => expect(options()).toEqual([]))
    expect(within(menu()).getByText(t('canvas.noCardsFound'))).toBeInTheDocument()
  })

  it('Enter on a card stores a default connector to it as one write and one undo step, selects it, and says so', async () => {
    const { pageId, alpha, gamma } = await openBoard()
    openMenuOn('Alpha')
    chooseRow(t('canvas.connectTo'))
    const search = within(menu()).getByRole('combobox', { name: t('canvas.searchCards') })
    fireEvent.change(search, { target: { value: 'Gamma' } })
    await waitFor(() => expect(options()).toEqual(['Gamma']))
    vi.mocked(announce).mockClear()

    fireEvent.keyDown(search, { key: 'Enter' })

    await waitFor(() => expect(queryMenu()).toBeNull())
    expect(drawn()).toEqual([`${alpha}>${gamma} (selected)`])
    await waitFor(() => expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${gamma}`]: '{}' }))
    expect(storedEdges(gamma)).toEqual({})
    await waitFor(() => expect(undoStack(pageId)).toHaveLength(1))
    // The canvas keeps its keys, which act on the connector.
    expect(selectedNames()).toEqual([])
    await waitFor(() => expect(document.activeElement).toBe(viewport()))
    await waitFor(() =>
      expect(said()).toEqual([t('canvas.connectorAdded', { source: 'Alpha', target: 'Gamma' })]),
    )
  })

  it('marks a card the source already runs to, and choosing it selects that connector and writes nothing', async () => {
    const { pageId, alpha, beta } = await openBoard(
      ({ alpha: a, beta: b }) => setText(a, `canvas_edge_${b}`, '{"line":"dashed"}'),
      1,
    )
    openMenuOn('Alpha')
    chooseRow(t('canvas.connectTo'))

    expect(options()).toEqual([`Beta${t('canvas.alreadyConnected')}`, 'Gamma'])
    fireEvent.click(within(menu()).getByRole('option', { name: /^Beta/ }))

    await waitFor(() => expect(queryMenu()).toBeNull())
    expect(drawn()).toEqual([`${alpha}>${beta} (selected)`])
    expect(screen.getByRole('toolbar', { name: t('canvas.connectorToolbarLabel') })).toBeVisible()
    await waitFor(() => expect(document.activeElement).toBe(viewport()))
    await landed()
    expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{"line":"dashed"}' })
    expect(undoStack(pageId)).toHaveLength(0)
  })

  it('the way back is a connector of its own: a card that runs to the source is not marked', async () => {
    const { alpha, beta } = await openBoard(
      ({ alpha: a, beta: b }) => setText(b, `canvas_edge_${a}`, '{}'),
      1,
    )
    openMenuOn('Alpha')
    chooseRow(t('canvas.connectTo'))
    expect(options()).toEqual(['Beta', 'Gamma'])

    fireEvent.click(within(menu()).getByRole('option', { name: 'Beta' }))

    await waitFor(() => expect(storedEdges(alpha)).toEqual({ [`canvas_edge_${beta}`]: '{}' }))
    expect(storedEdges(beta)).toEqual({ [`canvas_edge_${alpha}`]: '{}' })
  })

  it('a refused write takes the connector away and says why', async () => {
    const { pageId, alpha } = await openBoard()
    withBackend((cmd) =>
      cmd === 'set_canvas_properties'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )
    openMenuOn('Alpha')
    chooseRow(t('canvas.connectTo'))
    vi.mocked(announce).mockClear()

    fireEvent.click(within(menu()).getByRole('option', { name: 'Beta' }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(t('canvas.connectFailed', { reason: 'disk full' })),
    )
    expect(toast.error).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(drawn()).toEqual([]))
    expect(storedEdges(alpha)).toEqual({})
    expect(undoStack(pageId)).toHaveLength(0)
    expect(said()).toEqual([])
  })

  it('Escape closes the list and gives the canvas its keys, the card still selected', async () => {
    const { alpha } = await openBoard()
    openMenuOn('Alpha')
    chooseRow(t('canvas.connectTo'))
    const search = within(menu()).getByRole('combobox', { name: t('canvas.searchCards') })
    await waitFor(() => expect(document.activeElement).toBe(search))

    fireEvent.keyDown(search, { key: 'Escape' })

    await waitFor(() => expect(queryMenu()).toBeNull())
    expect(document.activeElement).toBe(viewport())
    expect(selectedNames()).toEqual(['Alpha'])
    await landed()
    expect(storedEdges(alpha)).toEqual({})
  })

  it('a mouse press in the search keeps its default, so it can place the caret', async () => {
    await openBoard()
    openMenuOn('Alpha')
    chooseRow(t('canvas.connectTo'))
    const search = within(menu()).getByRole('combobox', { name: t('canvas.searchCards') })

    expect(fireEvent.pointerDown(search, { pointerType: 'mouse' })).toBe(true)
  })
})

describe('CanvasView Connections', () => {
  it('lists the card’s drawn connectors, out and in, in reading order; choosing one selects it for its toolbar', async () => {
    let nested = ''
    const { alpha, beta, gamma, container } = await openBoard(({ alpha: a, beta: b, gamma: g }) => {
      nested = seedBlock(a, 'Nested')
      setText(g, `canvas_edge_${a}`, '{}')
      setText(a, `canvas_edge_${b}`, '{}')
      setText(b, `canvas_edge_${a}`, '{}')
      // Dangling: a nested block is no card, so this connector is never drawn or listed.
      setText(a, `canvas_edge_${nested}`, '{}')
    }, 3)
    openMenuOn('Alpha')
    chooseRow(t('canvas.connections'))

    const list = within(menu()).getByRole('list', { name: t('canvas.connections') })
    const rows = within(list).getAllByRole('button')
    expect(rows.map((r) => r.textContent)).toEqual([
      t('canvas.connectionTo', { name: 'Beta' }),
      t('canvas.connectionFrom', { name: 'Beta' }),
      t('canvas.connectionFrom', { name: 'Gamma' }),
    ])
    await waitFor(() => expect(document.activeElement).toBe(rows[0]))
    expect(await axe(container)).toHaveNoViolations()
    expect(await axe(menu())).toHaveNoViolations()
    vi.mocked(announce).mockClear()

    fireEvent.click(
      within(list).getByRole('button', { name: t('canvas.connectionFrom', { name: 'Gamma' }) }),
    )

    await waitFor(() => expect(queryMenu()).toBeNull())
    expect(drawn()).toEqual([
      `${gamma}>${alpha} (selected)`,
      `${beta}>${alpha}`,
      `${alpha}>${beta}`,
    ])
    expect(said()).toEqual([t('canvas.connectorSelected', { source: 'Gamma', target: 'Alpha' })])
    await waitFor(() => expect(document.activeElement).toBe(viewport()))
    // F6 reaches the connector's toolbar from there.
    fireEvent.keyDown(viewport(), { key: 'F6' })
    const toolbar = screen.getByRole('toolbar', { name: t('canvas.connectorToolbarLabel') })
    expect(document.activeElement).toBe(
      within(toolbar).getByRole('radio', { name: t('canvas.line.solid') }),
    )
    expect(storedEdges(alpha)).toEqual({
      [`canvas_edge_${beta}`]: '{}',
      [`canvas_edge_${nested}`]: '{}',
    })
  })

  it('says so when the card has none, and Escape gives the canvas its keys', async () => {
    await openBoard()
    openMenuOn('Beta')
    chooseRow(t('canvas.connections'))

    const none = within(menu()).getByText(t('canvas.noConnections'))
    await waitFor(() => expect(none.closest('[tabindex="-1"]')).toBe(document.activeElement))

    fireEvent.keyDown(document.activeElement ?? none, { key: 'Escape' })

    await waitFor(() => expect(queryMenu()).toBeNull())
    expect(document.activeElement).toBe(viewport())
    expect(selectedNames()).toEqual(['Beta'])
  })
})
