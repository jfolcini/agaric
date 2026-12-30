/**
 * CanvasView: a canvas page's top-level blocks as static cards at their stored places,
 * with the empty state, the loading skeleton and the truncation notice. Over the mock backend.
 * The camera (pan, zoom, fit) needs layout the test DOM has none of: `e2e/canvas-render.spec.ts`.
 * The fixtures give the viewport a size, so the board opens fitted with its cards mounted.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  SCOPE,
  seedBlock,
  seedCanvas,
  seedPlainPage,
  setText,
  sizeCanvasViewport,
} from '@/components/canvas/__tests__/canvas-fixtures'
import { CanvasView } from '@/components/canvas/CanvasView'
import { CanvasStore } from '@/components/canvas/engine/store'
import { useCanvasData } from '@/components/canvas/useCanvasData'
import type { PageSubtree } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import {
  createPageBlockStore,
  getPageStore,
  PageBlockContext,
  PageBlockStoreProvider,
} from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

type Answer = (cmd: string, args: unknown) => unknown

/** The mock backend, with `over` answering first where it returns something. */
function answerWith(over: Answer = () => undefined): void {
  vi.mocked(invoke).mockImplementation(
    async (cmd, args) => (await over(cmd, args)) ?? dispatch(cmd, args),
  )
}

function renderCanvas(pageId: string, title = 'Board') {
  return render(
    <PageBlockStoreProvider pageId={pageId}>
      <CanvasView pageId={pageId} pageTitle={title} />
    </PageBlockStoreProvider>,
  )
}

/** Each card's text and where its style puts it. */
function drawn(): Array<
  [text: string | null, transform: string, width: string, minHeight: string]
> {
  return screen
    .queryAllByTestId('canvas-card')
    .map((el) => [el.textContent, el.style.transform, el.style.width, el.style.minHeight])
}

let restoreViewport = (): void => {}

beforeEach(() => {
  restoreViewport = sizeCanvasViewport()
  seedBlocks()
  // The mock's ids repeat from test to test: names resolved in one must not leak into the next.
  useResolveStore.setState({ cache: new Map(), version: 0 })
  useSpaceStore.setState({ currentSpaceId: SCOPE.space_id })
  answerWith()
})

afterEach(() => restoreViewport())

describe('CanvasView', () => {
  afterEach(() => vi.restoreAllMocks())

  it('draws the top-level blocks as cards, placed by their rects and the rest in the grid beside them', async () => {
    const { pageId, ids } = seedCanvas([['Alpha', '[10,20,300,150]'], ['Beta'], ['Gamma']])
    seedBlock(ids[0] ?? '', 'Nested under alpha')
    const { container } = renderCanvas(pageId, 'Roadmap')

    const board = await screen.findByRole('application', {
      name: t('canvas.label', { title: 'Roadmap' }),
    })
    expect(board).toHaveAttribute('aria-roledescription', t('canvas.roleDescription'))
    // The grid starts a gap right of the placed card, level with its top.
    expect(drawn()).toEqual([
      ['Alpha+1 nested', 'translate(10px, 20px)', '300px', '150px'],
      ['Beta', 'translate(350px, 20px)', '240px', '120px'],
      ['Gamma', 'translate(630px, 20px)', '240px', '120px'],
    ])
    expect(screen.queryByRole('heading', { name: t('canvas.empty') })).not.toBeInTheDocument()
    // Each camera button names the key that does the same while the canvas has focus.
    expect(screen.getByRole('button', { name: `${t('graph.zoomReset')} (1)` })).toBeEnabled()
    // A board narrower than the viewport opens at 100 %: fitting it never enlarges it.
    expect(screen.getByRole('button', { name: `${t('canvas.zoomActual')} (0)` })).toBeDisabled()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('shows a card’s task as pictures: its checkbox, its priority and dates, a finished one struck through', async () => {
    const { pageId, ids } = seedCanvas([['Paint'], ['Sow'], ['Plain']])
    const [paint = '', sow = ''] = ids
    dispatch('set_todo_state', { blockId: paint, state: 'DONE' })
    dispatch('set_todo_state', { blockId: sow, state: 'TODO' })
    dispatch('set_priority', { blockId: sow, level: '1' })
    dispatch('set_due_date', { blockId: sow, date: '2020-01-02' })
    const { container } = renderCanvas(pageId)
    const card = (name: string) => screen.findByRole('treeitem', { name })

    const done = await card('Paint')
    expect(within(done).getByTestId('task-checkbox-done')).toBeInTheDocument()
    expect(within(done).getByText('Paint').closest('.line-through')).not.toBeNull()
    expect(done).toHaveAccessibleDescription(/^Done, Rectangle, /)

    const open = await card('Sow')
    expect(within(open).getByTestId('task-checkbox-todo')).toBeInTheDocument()
    expect(within(open).getByText('Sow').closest('.line-through')).toBeNull()
    expect(within(open).getByTestId('priority-badge')).toHaveTextContent('P1')
    expect(open).toHaveAccessibleDescription(/^To do, P1, .*January 2, 2020.*, Rectangle, /)
    // Ticking is the Blocks view's.
    expect(within(open).queryAllByRole('button')).toEqual([])

    const plain = await card('Plain')
    expect(plain.querySelector('.task-checkbox')).toBeNull()
    expect(plain).toHaveAccessibleDescription(/^Rectangle, /)
    expect(await axe(container)).toHaveNoViolations()
  })

  it('counts the blocks under a card at any depth in its corner, whose press shows the outline there', async () => {
    const { pageId, ids } = seedCanvas([['Alpha'], ['Beta']])
    const [alpha = ''] = ids
    seedBlock(seedBlock(alpha, 'Child'), 'Grandchild')
    const openInOutline = vi.fn()
    const { container } = render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" openInOutline={openInOutline} />
      </PageBlockStoreProvider>,
    )

    const chip = await screen.findByRole('button', { name: t('canvas.nested', { count: 2 }) })
    expect(chip.closest('[data-card-id]')).toHaveAttribute('data-card-id', alpha)
    expect(screen.getAllByTestId('canvas-card-nested')).toHaveLength(1)
    expect(await axe(container)).toHaveNoViolations()
    fireEvent.click(chip)
    expect(openInOutline).toHaveBeenCalledExactlyOnceWith(alpha)
  })

  it('a block made or placed elsewhere shows on the next read, and no other card shifts', async () => {
    const { pageId, ids } = seedCanvas([['Alpha', '[10,20,300,150]'], ['Beta'], ['Gamma']])
    renderCanvas(pageId)
    await waitFor(() => expect(drawn()).toHaveLength(3))
    const reload = () => act(async () => getPageStore(pageId)?.getState().load())

    seedBlock(pageId, 'Delta')
    await reload()
    // The new card takes the grid's next slot.
    await waitFor(() =>
      expect(drawn()).toEqual([
        ['Alpha', 'translate(10px, 20px)', '300px', '150px'],
        ['Beta', 'translate(350px, 20px)', '240px', '120px'],
        ['Gamma', 'translate(630px, 20px)', '240px', '120px'],
        ['Delta', 'translate(910px, 20px)', '240px', '120px'],
      ]),
    )

    dispatch('set_property', {
      blockId: ids[1],
      key: 'canvas_rect',
      value: { value_text: '[-500,400,200,100]' },
    })
    await reload()
    // Beta leaves the grid; its slot stays empty rather than pulling the others along.
    await waitFor(() =>
      expect(drawn()).toEqual([
        ['Alpha', 'translate(10px, 20px)', '300px', '150px'],
        ['Beta', 'translate(-500px, 400px)', '200px', '100px'],
        ['Gamma', 'translate(630px, 20px)', '240px', '120px'],
        ['Delta', 'translate(910px, 20px)', '240px', '120px'],
      ]),
    )
  })

  it('shows a busy skeleton until the page is read', async () => {
    const { pageId } = seedCanvas([['Alpha']])
    answerWith((cmd) => (cmd === 'load_page_subtree' ? new Promise(() => {}) : undefined))
    const { container } = renderCanvas(pageId)

    expect(screen.getByRole('status', { name: t('common.loading') })).toHaveAttribute(
      'aria-busy',
      'true',
    )
    expect(screen.queryByRole('application')).not.toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('a canvas with no blocks says so and how to add a card', async () => {
    const { pageId } = seedCanvas([])
    const { container } = renderCanvas(pageId)

    expect(await screen.findByRole('heading', { name: t('canvas.empty') })).toBeInTheDocument()
    expect(screen.getByText(t('canvas.emptyHint'))).toBeInTheDocument()
    expect(drawn()).toEqual([])
    expect(await axe(container)).toHaveNoViolations()
  })

  it('on a touch phone, which adds no card, a canvas with no blocks points at the Blocks view', async () => {
    const matchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const touchPoints = Object.getOwnPropertyDescriptor(navigator, 'maxTouchPoints')
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        // A coarse pointer on a short screen: a phone on its side (`usePhoneLayout`).
        matches: query.includes('coarse') || query.includes('max-device-height'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    })
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 })
    try {
      const { pageId } = seedCanvas([])
      renderCanvas(pageId)

      expect(await screen.findByText(t('canvas.emptyHintTouch'))).toBeInTheDocument()
      expect(screen.queryByText(t('canvas.emptyHint'))).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: t('canvas.addCard') })).toBeNull()
    } finally {
      if (matchMedia) Object.defineProperty(window, 'matchMedia', matchMedia)
      if (touchPoints) Object.defineProperty(navigator, 'maxTouchPoints', touchPoints)
      else Reflect.deleteProperty(navigator, 'maxTouchPoints')
    }
  })

  it('says so where the page was cut at the subtree cap', async () => {
    const { pageId } = seedCanvas([['Alpha'], ['Beta']])
    answerWith((cmd, args) =>
      cmd === 'load_page_subtree'
        ? { ...(dispatch(cmd, args) as object), truncated: true, total: 9000 }
        : undefined,
    )
    renderCanvas(pageId)

    await waitFor(() => expect(drawn()).toHaveLength(2))
    expect(screen.getByRole('status')).toHaveTextContent(
      t('blockTree.truncatedNotice', { shown: 2, total: 9000 }),
    )
  })

  it('still draws the cards, unplaced, when their properties cannot be read', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const { pageId } = seedCanvas([['Alpha', '[10,20,300,150]'], ['Beta']])
    answerWith((cmd) =>
      cmd === 'get_batch_properties' ? Promise.reject(new Error('disk gone')) : undefined,
    )
    renderCanvas(pageId)

    await waitFor(() =>
      expect(drawn()).toEqual([
        ['Alpha', 'translate(0px, 0px)', '240px', '120px'],
        ['Beta', 'translate(280px, 0px)', '240px', '120px'],
      ]),
    )
    expect(warn).toHaveBeenCalledWith(
      'CanvasView',
      'Failed to load the cards’ properties',
      { pageId },
      expect.anything(),
    )
  })

  it('a read that answers after a failed first one puts the unplaced cards beside the placed', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const { pageId } = seedCanvas([['Alpha', '[10,20,300,150]'], ['Beta']])
    let failed = false
    answerWith((cmd) => {
      if (cmd !== 'get_batch_properties' || failed) return undefined
      failed = true
      return Promise.reject(new Error('disk busy'))
    })
    renderCanvas(pageId)
    await waitFor(() => expect(drawn()).toHaveLength(2))

    await act(async () => getPageStore(pageId)?.getState().load())

    await waitFor(() =>
      expect(drawn()).toEqual([
        ['Alpha', 'translate(10px, 20px)', '300px', '150px'],
        ['Beta', 'translate(350px, 20px)', '240px', '120px'],
      ]),
    )
  })
})

describe('CanvasView zoomed far out', () => {
  const titles = () => screen.queryAllByTestId('canvas-card-title').map((el) => el.textContent)
  /** Cards 5,000 px apart: the board fits the 1,000 px viewport at about 17 %, the far tier. */
  const far = (i: number) => `[${(i % 2) * 5000},${Math.floor(i / 2) * 2000},240,120]`

  it('titles each card by its first line as plain text, and Untitled where that has no text', async () => {
    const linked = seedPlainPage('Eng/Platform/Observability')
    const { pageId } = seedCanvas([
      [`[[${linked}]] **notes**\nsecond line`, far(0)],
      ['\nonly a second line', far(1)],
      ['```\ncode\n```', far(2)],
      ['![a photo](photo.png)', far(3)],
    ])
    renderCanvas(pageId)

    const untitled = t('block.untitled')
    // A namespaced page link reads as its leaf, as its chip does.
    await waitFor(() =>
      expect(titles()).toEqual(['Observability notes', untitled, untitled, untitled]),
    )
    expect(screen.queryAllByTestId('block-static')).toHaveLength(0)
  })

  it('a title follows a rename of the page it links to', async () => {
    const linked = seedPlainPage('Old name')
    const { pageId } = seedCanvas([
      [`See [[${linked}]]`, far(0)],
      ['Other', far(1)],
    ])
    renderCanvas(pageId)
    await waitFor(() => expect(titles()).toEqual(['See Old name', 'Other']))

    act(() => useResolveStore.getState().set(linked, 'New name', false))

    await waitFor(() => expect(titles()).toEqual(['See New name', 'Other']))
  })
})

/** `useCanvasData` on `pageId`, filling a store of its own. */
function readCanvas(pageId: string) {
  const canvasStore = new CanvasStore()
  const pageStore = createPageBlockStore(pageId)
  const hook = renderHook(() => useCanvasData(pageId, canvasStore), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <PageBlockContext.Provider value={pageStore}>{children}</PageBlockContext.Provider>
    ),
  })
  return { canvasStore, pageStore, hook }
}

/** Let the answers given so far land. */
const landed = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

describe('useCanvasData', () => {
  it('a read that answers after a newer one does not put the cards back', async () => {
    const { pageId, ids } = seedCanvas([['Alpha', '[0,0,240,120]']])
    const alpha = ids[0] ?? ''
    // Each read's answer is the backend's as it stood when asked, given when the test says.
    const answers: Array<() => void> = []
    answerWith((cmd, args) => {
      if (cmd !== 'get_batch_properties') return undefined
      const answer = dispatch(cmd, args)
      return new Promise((resolve) => {
        answers.push(() => resolve(answer))
      })
    })
    const { canvasStore, pageStore } = readCanvas(pageId)
    await waitFor(() => expect(answers.length).toBeGreaterThan(0))
    await landed()
    const older = [...answers]

    setText(alpha, 'canvas_rect', '[500,600,240,120]')
    await act(async () => pageStore.getState().load())
    await waitFor(() => expect(answers).toHaveLength(older.length + 1))
    answers.at(-1)?.()
    await landed()
    expect(canvasStore.cards.get(alpha)).toEqual({ id: alpha, x: 500, y: 600, w: 240, h: 120 })

    for (const answer of older) answer()
    await landed()
    expect(canvasStore.cards.get(alpha)).toEqual({ id: alpha, x: 500, y: 600, w: 240, h: 120 })
  })

  it('reads the properties of more cards than one call may name', async () => {
    const { pageId, ids } = seedCanvas([['Last', '[7000,8000,240,120]']])
    const last = ids[0] ?? ''
    answerWith((cmd, args) => {
      // The one card's row over and over, which costs the mock no write.
      if (cmd === 'load_page_subtree') {
        const page = dispatch(cmd, args) as PageSubtree
        const more = Array.from({ length: MAX_BATCH_BLOCK_IDS }, (_, i) =>
          page.blocks.map((row) => ({ ...row, id: `CARD_${i}` })),
        )
        return { ...page, blocks: [...more.flat(), ...page.blocks] }
      }
      // The backend's cap, which the mock does not have.
      return cmd === 'get_batch_properties' &&
        (args as { blockIds: string[] }).blockIds.length > MAX_BATCH_BLOCK_IDS
        ? Promise.reject(new Error('too many ids'))
        : undefined
    })
    const { canvasStore, hook } = readCanvas(pageId)

    await waitFor(() => expect(hook.result.current).toBe(true))
    expect(canvasStore.cards.size).toBe(MAX_BATCH_BLOCK_IDS + 1)
    expect(canvasStore.cards.get(last)).toEqual({ id: last, x: 7000, y: 8000, w: 240, h: 120 })
  })
})
