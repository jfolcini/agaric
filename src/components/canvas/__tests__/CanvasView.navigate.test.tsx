/**
 * CanvasView opened at a card (#7214): a navigation's target (`selectedBlockId`, set by a search
 * result, a backlink or a link) is selected and centred once it is a card of the board, said once,
 * and spent; a block the board does not draw is left for the outline, and the user picking cards
 * first ends the wait for one not drawn yet. A link in a card is followed: a `[[page]]` opens its
 * page, a `((block))` of the board is such a target. Over the mock backend; the fixtures size the
 * viewport to 1,000 × 600. `e2e/canvas-open-at-card.spec.ts` opens a search result and follows the
 * links on the real backend.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { axe } from '@/__tests__/helpers/axe'
import {
  SCOPE,
  seedBlock,
  seedCanvas,
  seedPlainPage,
  sizeCanvasViewport,
  withBackend,
} from '@/components/canvas/__tests__/canvas-fixtures'
import { CanvasView } from '@/components/canvas/CanvasView'
import { setActiveEditor } from '@/editor/active-editor'
import { announce } from '@/lib/announcer'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { useBlockStore } from '@/stores/blocks'
import { useNavigationStore } from '@/stores/navigation'
import { getPageStore, PageBlockStoreProvider } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))
let touch = false
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => touch }))

type Seed = ReadonlyArray<readonly [text: string, rect?: string]>

/** Alpha at (0, 0) and Far at (4000, 3000), each 240 × 120: fitted, cards show only titles. */
const FAR_BOARD: Seed = [
  ['Alpha', '[0,0,240,120]'],
  ['Far', '[4000,3000,240,120]'],
]

async function openBoard(cards: Seed, target?: (ids: string[]) => string) {
  const { pageId, ids } = seedCanvas(cards)
  if (target) useNavigationStore.setState({ selectedBlockId: target(ids) })
  const { container } = render(
    <PageBlockStoreProvider pageId={pageId}>
      <CanvasView pageId={pageId} pageTitle="Board" />
    </PageBlockStoreProvider>,
  )
  await waitFor(() => expect(screen.queryByTestId('canvas-loading')).toBeNull())
  return { pageId, ids, container }
}

const viewport = () => screen.getByTestId('canvas-viewport')
const world = () => screen.getByTestId('canvas-world')
const target = () => useNavigationStore.getState().selectedBlockId
const selectedIds = () =>
  screen
    .queryAllByRole('treeitem', { selected: true })
    .map((el) => el.closest<HTMLElement>('[data-card-id]')?.dataset['cardId'])
const said = () => vi.mocked(announce).mock.calls.map(([message]) => message)

/** The camera's translation and zoom, as the world's transform holds them. */
function camera(): [tx: number, ty: number, k: number] {
  const [tx = 0, ty = 0, k = 1] = [...world().style.transform.matchAll(/-?\d+(?:\.\d+)?/g)].map(
    Number,
  )
  return [tx, ty, k]
}

/** The camera that puts world point (`x`, `y`) at the viewport's middle at zoom `k`. */
const centredOn = (x: number, y: number, k: number): [number, number, number] => [
  500 - k * x,
  300 - k * y,
  k,
]

function click(id: string): void {
  const card = screen.getAllByTestId('canvas-card').find((c) => c.dataset['cardId'] === id)
  if (!card) throw new Error(`no card ${id}`)
  const mouse = { pointerId: 1, pointerType: 'mouse', button: 0 }
  fireEvent.pointerDown(card, { ...mouse, buttons: 1, clientX: 1, clientY: 1 })
  fireEvent.pointerUp(viewport(), { ...mouse, buttons: 0 })
}

let restoreViewport = (): void => {}

beforeEach(() => {
  vi.clearAllMocks()
  restoreViewport = sizeCanvasViewport()
  seedBlocks()
  useResolveStore.setState({ cache: new Map(), version: 0 })
  useSpaceStore.setState({ currentSpaceId: SCOPE.space_id })
  useUndoStore.setState({ pages: new Map() })
  useBlockStore.setState({ focusedBlockId: null })
  useNavigationStore.setState({ selectedBlockId: null })
  touch = false
  setActiveEditor(null)
  withBackend()
})

afterEach(() => restoreViewport())

describe('CanvasView opened at a card', () => {
  it('selects the target card, centres it at 100 % on a board fitted to titles, says so and spends it', async () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    onTestFinished(() => focus.mockRestore())
    const { ids, container } = await openBoard(FAR_BOARD, ([, far = '']) => far)
    const [, far = ''] = ids

    await waitFor(() => expect(selectedIds()).toEqual([far]))
    // Far's centre, (4120, 3060), at the middle of the viewport, at 100 %.
    expect(camera()).toEqual(centredOn(4120, 3060, 1))
    expect(said()).toEqual([t('canvas.cardSelected', { name: 'Far' })])
    expect(target()).toBeNull()
    // The keys act on it at once: the canvas has the focus, pointing at the card.
    expect(document.activeElement).toBe(viewport())
    // The test DOM scrolls nothing: the page keeping its scroll shows only in the call.
    expect(focus.mock.calls.filter((_, i) => focus.mock.contexts[i] === viewport())).toEqual([
      [{ preventScroll: true }],
    ])
    expect(viewport()).toHaveAttribute('aria-activedescendant', `canvas-card-${far}`)
    expect(await axe(container)).toHaveNoViolations()
  })

  it('on a touch screen selects and centres the target card as anywhere, and a tap on empty canvas clears it', async () => {
    touch = true
    const { ids } = await openBoard(FAR_BOARD, ([, far = '']) => far)
    await waitFor(() => expect(target()).toBeNull())

    expect(camera()).toEqual(centredOn(4120, 3060, 1))
    expect(selectedIds()).toEqual([ids[1]])
    expect(said()).toEqual([t('canvas.cardSelected', { name: 'Far' })])
    expect(document.activeElement).toBe(viewport())

    const finger = { pointerId: 2, pointerType: 'touch', button: 0, isPrimary: true }
    fireEvent.pointerDown(viewport(), { ...finger, buttons: 1, clientX: 1, clientY: 1 })
    fireEvent.pointerUp(viewport(), { ...finger, buttons: 0 })
    expect(selectedIds()).toEqual([])
  })

  it('a later navigation to a card of the open board centres it at the zoom it has', async () => {
    const { ids } = await openBoard([
      ['Alpha', '[0,0,240,120]'],
      ['Beta', '[1300,0,240,120]'],
    ])
    const [alpha = ''] = ids
    const [, , k] = camera()
    // Fitted, the board is drawn smaller than 100 %, but not titles-only.
    expect(k).toBeLessThan(1)
    expect(k).toBeGreaterThan(0.5)

    act(() => {
      useNavigationStore.setState({ selectedBlockId: alpha })
    })

    expect(selectedIds()).toEqual([alpha])
    expect(camera()).toEqual(centredOn(120, 60, k))
    expect(target()).toBeNull()
  })

  it('leaves a block nested under a card to the outline, and the camera where it opened', async () => {
    const { pageId, ids } = seedCanvas(FAR_BOARD)
    const nested = seedBlock(ids[0] ?? '', 'Nested under Alpha')
    useNavigationStore.setState({ selectedBlockId: nested })
    render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" />
      </PageBlockStoreProvider>,
    )
    await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(2))
    const opened = camera()

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(selectedIds()).toEqual([])
    expect(target()).toBe(nested)
    expect(camera()).toEqual(opened)
    expect(said()).toEqual([])
  })

  it('a card not drawn yet is selected and centred once it is, unplaced as it arrives', async () => {
    const { pageId } = await openBoard(FAR_BOARD)
    const opened = camera()
    // Synced from another device after the board opened: a block the page store has not read.
    const late = seedBlock(pageId, 'Late')
    act(() => {
      useNavigationStore.setState({ selectedBlockId: late })
    })
    expect(target()).toBe(late)
    expect(camera()).toEqual(opened)

    await act(() => getPageStore(pageId)?.getState().load())

    await waitFor(() => expect(selectedIds()).toEqual([late]))
    // The unplaced grid starts right of the placed cards, level with their top: past Far's right
    // edge, 4240, and a gap of 40, so Late's centre is (4400, 60).
    expect(camera()).toEqual(centredOn(4400, 60, 1))
    expect(target()).toBeNull()
  })

  it('the user picking a card first ends the wait for one not drawn yet', async () => {
    const { pageId, ids } = await openBoard(FAR_BOARD)
    const [alpha = ''] = ids
    const late = seedBlock(pageId, 'Late')
    act(() => {
      useNavigationStore.setState({ selectedBlockId: late })
    })

    click(alpha)
    expect(target()).toBeNull()
    await act(() => getPageStore(pageId)?.getState().load())
    await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(3))

    expect(selectedIds()).toEqual([alpha])
  })

  it('lands on an unplaced card of a board whose layout could not be read', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    withBackend((cmd) =>
      cmd === 'get_batch_properties' ? Promise.reject(new Error('disk gone')) : undefined,
    )
    const { ids } = await openBoard(FAR_BOARD, ([, far = '']) => far)
    const [, far = ''] = ids

    await waitFor(() => expect(selectedIds()).toEqual([far]))
    // Read as unplaced, Far is the second cell of the grid: 240 wide, 40 apart, 120 tall.
    expect(camera()).toEqual(centredOn(280 + 120, 60, 1))
    expect(target()).toBeNull()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('A link in a card of the canvas', () => {
  /** The board of `cards`, the first card's text then made `text(ids)`; navigation goes to `open`. */
  async function openLinked(cards: Seed, text: (ids: string[]) => string) {
    const { pageId, ids } = seedCanvas(cards)
    dispatch('edit_block', { blockId: ids[0], toText: text(ids) })
    const open = vi.fn()
    render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" onNavigateToPage={open} />
      </PageBlockStoreProvider>,
    )
    await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(cards.length))
    return { ids, open }
  }

  it('a click on a [[page]] link opens that page', async () => {
    const linked = seedPlainPage('Linked page')
    const { open } = await openLinked([['Alpha', '[0,0,240,120]']], () => `Alpha [[${linked}]]`)

    fireEvent.click(screen.getByTestId('block-link-chip'))

    await waitFor(() => expect(open).toHaveBeenCalledWith(linked, 'Linked page'))
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('a click on a ((block)) ref to a card of the board selects and centres that card', async () => {
    const { ids, open } = await openLinked(
      [
        ['Alpha', '[0,0,240,120]'],
        ['Beta', '[1300,0,240,120]'],
      ],
      ([, beta]) => `Alpha ((${beta}))`,
    )
    const [, beta = ''] = ids
    const [, , k] = camera()

    fireEvent.click(screen.getByTestId('block-ref-chip'))

    await waitFor(() => expect(selectedIds()).toEqual([beta]))
    expect(camera()).toEqual(centredOn(1420, 60, k))
    expect(target()).toBeNull()
    expect(open).not.toHaveBeenCalled()
  })
})
