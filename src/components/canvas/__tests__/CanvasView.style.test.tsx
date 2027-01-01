/**
 * CanvasView's selection toolbar: the selected cards' shape and colour, written as one
 * write and one undo step however many are selected and taken back with a toast when refused,
 * and its `⋯` menu, which Shift+F10 or the Menu key opens and whose rows edit a card, open the
 * Blocks view at it where the page offers that, copy a link to it and delete it (its *Connect to…*
 * and *Connections*: `CanvasView.connect-menu.test.tsx`); where it sits. Over the mock backend;
 * `e2e/canvas-style.spec.ts` runs the same on the real backend, with real layout and the
 * toolbar's hiding while the camera or a card moves.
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
  withBackend,
} from '@/components/canvas/__tests__/canvas-fixtures'
import { CanvasView } from '@/components/canvas/CanvasView'
import { getActiveEditor, setActiveEditor } from '@/editor/active-editor'
import type { PropertyRow } from '@/lib/bindings'
import { writeText } from '@/lib/clipboard'
import { t } from '@/lib/i18n'
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { useBlockStore } from '@/stores/blocks'
import { getPageStore, PageBlockStoreProvider } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

vi.mock('@/components/EmojiPicker/EmojiPicker', () => ({
  EmojiPicker: ({ onSelect }: { onSelect: (char: string) => void }) => (
    <button type="button" onClick={() => onSelect('🍄')}>
      mushroom
    </button>
  ),
}))
vi.mock('@/lib/clipboard', () => ({ writeText: vi.fn(() => Promise.resolve()) }))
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
  container: HTMLElement
}

/** Alpha at (0, 0) and Beta at (400, 0), each 240 × 120, drawn at 100 %. */
async function openBoard(
  before: (ids: string[]) => void = () => {},
  openInOutline?: (id: string) => void,
): Promise<Board> {
  const { pageId, ids } = seedCanvas([
    ['Alpha', '[0,0,240,120]'],
    ['Beta', '[400,0,240,120]'],
  ])
  before(ids)
  const { container } = render(
    <PageBlockStoreProvider pageId={pageId}>
      <CanvasView pageId={pageId} pageTitle="Board" openInOutline={openInOutline} />
    </PageBlockStoreProvider>,
  )
  await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(2))
  const [alpha = '', beta = ''] = ids
  return { pageId, alpha, beta, container }
}

const viewport = () => screen.getByTestId('canvas-viewport')
const toolbar = () => screen.getByRole('toolbar', { name: t('canvas.toolbarLabel') })
const radio = (name: string) => within(toolbar()).getByRole('radio', { name })
const cardOf = (id: string): HTMLElement => {
  const el = screen.queryAllByTestId('canvas-card').find((c) => c.dataset['cardId'] === id)
  if (!el) throw new Error(`no card ${id}`)
  return el
}
const menuRows = () =>
  within(screen.getByRole('dialog', { name: t('canvas.moreActions') }))
    .getAllByRole('button')
    .map((b) => b.textContent)
const menuRow = (name: string) => screen.getByRole('button', { name })

const MOUSE = { pointerId: 1, pointerType: 'mouse', button: 0 }

function click(el: Element, init: object = {}): void {
  fireEvent.pointerDown(el, { ...MOUSE, buttons: 1, clientX: 300, clientY: 200, ...init })
  fireEvent.pointerUp(viewport(), { ...MOUSE, buttons: 0, ...init })
}

/** Select card `id`, the canvas focused as a click on it leaves it. */
function select(id: string, init: object = {}): void {
  click(cardOf(id), init)
  act(() => viewport().focus())
}

/** The style keys the mock backend holds for a block. */
function storedStyle(blockId: string): Record<string, string | null> {
  const rows = dispatch('get_batch_properties', { blockIds: [blockId] }) as Record<
    string,
    PropertyRow[]
  >
  return Object.fromEntries(
    (rows[blockId] ?? [])
      .filter((row) => row.key === 'canvas_shape' || row.key === 'canvas_color')
      .map((row) => [row.key, row.value_text]),
  )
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
  useBlockStore.setState({ focusedBlockId: null })
  setActiveEditor(null)
  withBackend()
})

afterEach(() => {
  restoreViewport()
  lowCap.value = null
})

describe('CanvasView selection toolbar: style', () => {
  it('shows over a selected card, and its shape and colour are stored and described', async () => {
    const { alpha, beta, container } = await openBoard()
    expect(screen.queryByRole('toolbar')).toBeNull()

    select(alpha)
    expect(radio(t('canvas.shape.rectangle'))).toHaveAttribute('aria-checked', 'true')
    // Each shape and colour names itself in a tooltip too.
    for (const name of [t('canvas.shape.diamond'), t('tagList.color.blue')]) {
      expect(radio(name)).toHaveAttribute('data-slot', 'tooltip-trigger')
    }
    expect(cardOf(alpha)).toHaveAccessibleDescription(
      t('canvas.cardDescription', {
        count: 0,
        shape: t('canvas.shape.rectangle'),
        color: t('canvas.colorNone'),
      }),
    )
    fireEvent.click(radio(t('canvas.shape.ellipse')))
    fireEvent.click(radio(t('tagList.color.blue')))

    expect(cardOf(alpha)).toHaveAttribute('data-shape', 'ellipse')
    expect(cardOf(alpha)).toHaveAttribute('data-color', 'blue')
    expect(cardOf(alpha)).toHaveAccessibleDescription('Ellipse, Blue, 0 connections')
    await waitFor(() =>
      expect(storedStyle(alpha)).toEqual({ canvas_shape: 'ellipse', canvas_color: 'blue' }),
    )
    expect(radio(t('canvas.shape.ellipse'))).toHaveAttribute('aria-checked', 'true')
    expect(radio(t('tagList.color.blue'))).toHaveAttribute('aria-checked', 'true')
    expect(storedStyle(beta)).toEqual({})
    expect(await axe(container)).toHaveNoViolations()
  })

  it('No color and Rectangle delete the keys', async () => {
    const { alpha } = await openBoard(([a = '']) => {
      setText(a, 'canvas_shape', 'diamond')
      setText(a, 'canvas_color', 'rose')
    })
    select(alpha)
    expect(radio(t('canvas.shape.diamond'))).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(within(toolbar()).getByRole('button', { name: t('canvas.clearColor') }))
    fireEvent.click(radio(t('canvas.shape.rectangle')))

    expect(cardOf(alpha)).not.toHaveAttribute('data-color')
    expect(cardOf(alpha)).toHaveAttribute('data-shape', 'rectangle')
    await waitFor(() => expect(storedStyle(alpha)).toEqual({}))
    expect(within(toolbar()).getByRole('button', { name: t('canvas.clearColor') })).toBeDisabled()
  })

  it('restyles every selected card as one undo step, and checks nothing the cards differ in', async () => {
    const { pageId, alpha, beta } = await openBoard(([a = '']) => {
      setText(a, 'canvas_shape', 'ellipse')
      setText(a, 'canvas_color', 'amber')
    })
    select(alpha)
    select(beta, { shiftKey: true })
    expect(
      within(toolbar())
        .getAllByRole('radio')
        .filter((r) => r.getAttribute('aria-checked') === 'true'),
    ).toEqual([])
    expect(within(toolbar()).getByRole('button', { name: t('canvas.clearColor') })).toBeEnabled()

    fireEvent.click(radio(t('canvas.shape.diamond')))

    await waitFor(() => expect(storedStyle(beta)).toEqual({ canvas_shape: 'diamond' }))
    expect(storedStyle(alpha)).toEqual({ canvas_shape: 'diamond', canvas_color: 'amber' })
    expect(undoStack(pageId)).toHaveLength(1)
    await act(async () => {
      await useUndoStore.getState().undo(pageId)
      // What the app's undo path does after an undo (`refreshAfterUndoRedo`).
      await getPageStore(pageId)?.getState().load()
    })
    expect(storedStyle(alpha)).toEqual({ canvas_shape: 'ellipse', canvas_color: 'amber' })
    expect(storedStyle(beta)).toEqual({})
    await waitFor(() => expect(cardOf(beta)).toHaveAttribute('data-shape', 'rectangle'))
    expect(cardOf(alpha)).toHaveAttribute('data-shape', 'ellipse')
  })

  it('a refused write puts the cards back and says why', async () => {
    const { pageId, alpha } = await openBoard()
    withBackend((cmd) =>
      cmd === 'set_canvas_properties'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )
    select(alpha)

    fireEvent.click(radio(t('canvas.shape.diamond')))
    expect(cardOf(alpha)).toHaveAttribute('data-shape', 'diamond')

    await waitFor(() => expect(cardOf(alpha)).toHaveAttribute('data-shape', 'rectangle'))
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(t('canvas.styleFailed', { reason: 'disk full' }))
    expect(storedStyle(alpha)).toEqual({})
    expect(undoStack(pageId)).toHaveLength(0)
  })

  it('refuses to restyle more cards than one write carries, with a message', async () => {
    // Every step costs time per drawn card, and 5,000 of them outlast the timeout under load.
    lowCap.value = 3
    const texts = Array.from({ length: MAX_BATCH_BLOCK_IDS + 1 }, (_, i) => `Card ${i}`)
    const { pageId, ids } = seedCanvas(texts.map((text): [string] => [text]))
    render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" />
      </PageBlockStoreProvider>,
    )
    await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(texts.length))
    fireEvent.keyDown(viewport(), { key: 'a', ctrlKey: true })

    fireEvent.click(radio(t('canvas.shape.diamond')))

    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(
      t('canvas.styleTooMany', { max: MAX_BATCH_BLOCK_IDS }),
      { id: 'canvas-too-many' },
    )
    expect(cardOf(ids[0] ?? '')).toHaveAttribute('data-shape', 'rectangle')
    await landed()
    expect(storedStyle(ids[0] ?? '')).toEqual({})
    expect(undoStack(pageId)).toHaveLength(0)
  })

  it('describes a card’s connections, and follows them', async () => {
    const { alpha, beta } = await openBoard(([a = '', b = '']) =>
      setText(a, `canvas_edge_${b}`, '{}'),
    )

    expect(cardOf(alpha)).toHaveAccessibleDescription('Rectangle, no color, 1 connection')
    expect(cardOf(beta)).toHaveAccessibleDescription('Rectangle, no color, 1 connection')

    // A connector to a card in the Trash is not drawn.
    select(beta)
    fireEvent.keyDown(viewport(), { key: 'F10', shiftKey: true })
    fireEvent.click(menuRow(t('action.delete')))
    await waitFor(() =>
      expect(cardOf(alpha)).toHaveAccessibleDescription('Rectangle, no color, 0 connections'),
    )
  })

  it('is absent while a card is edited, and Escape and Enter on it never reach the canvas', async () => {
    const { alpha } = await openBoard()
    select(alpha)
    const more = within(toolbar()).getByRole('button', { name: t('canvas.moreActions') })

    act(() => more.focus())
    fireEvent.keyDown(more, { key: 'Enter' })
    fireEvent.keyDown(more, { key: ' ' })
    fireEvent.keyDown(more, { key: 'Escape' })
    await landed()
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    expect(document.activeElement).toBe(viewport())
    expect(cardOf(alpha)).toHaveAttribute('data-selected')

    fireEvent.keyDown(viewport(), { key: 'Enter' })
    await waitFor(() => expect(useBlockStore.getState().focusedBlockId).toBe(alpha))
    expect(screen.queryByRole('toolbar')).toBeNull()
  })
})

describe('CanvasView selection toolbar: menu', () => {
  afterEach(() => vi.restoreAllMocks())

  it('Shift+F10 opens it on the canvas, and Escape closes it and gives the canvas its keys', async () => {
    const { alpha, container } = await openBoard()
    select(alpha)

    fireEvent.keyDown(viewport(), { key: 'F10', shiftKey: true })
    expect(menuRows()).toEqual([
      t('canvas.editText'),
      t('contextMenu.insertEmoji'),
      t('canvas.connectTo'),
      t('canvas.connections'),
      t('palette.actionCopyBlockLink'),
      t('action.delete'),
    ])
    await waitFor(() => expect(document.activeElement).toBe(menuRow(t('canvas.editText'))))
    expect(await axe(container)).toHaveNoViolations()
    expect(
      await axe(screen.getByRole('dialog', { name: t('canvas.moreActions') })),
    ).toHaveNoViolations()

    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: t('canvas.moreActions') })).toBeNull(),
    )
    expect(document.activeElement).toBe(viewport())
    expect(cardOf(alpha)).toHaveAttribute('data-selected')
  })

  it('the Menu key opens it too', async () => {
    const { alpha } = await openBoard()
    select(alpha)

    fireEvent.keyDown(viewport(), { key: 'ContextMenu' })

    expect(menuRows()).toEqual([
      t('canvas.editText'),
      t('contextMenu.insertEmoji'),
      t('canvas.connectTo'),
      t('canvas.connections'),
      t('palette.actionCopyBlockLink'),
      t('action.delete'),
    ])
  })

  it('holds only Delete for several cards, and Shift+F10 opens nothing with none', async () => {
    const { alpha, beta } = await openBoard()
    fireEvent.keyDown(viewport(), { key: 'F10', shiftKey: true })
    expect(screen.queryByRole('dialog', { name: t('canvas.moreActions') })).toBeNull()

    select(alpha)
    select(beta, { shiftKey: true })
    fireEvent.keyDown(viewport(), { key: 'F10', shiftKey: true })

    expect(menuRows()).toEqual([t('action.delete')])
  })

  it('the menu key opens it from a button of the toolbar too', async () => {
    const { beta } = await openBoard()
    select(beta)
    const more = screen.getByRole('button', { name: t('canvas.moreActions') })
    fireEvent.keyDown(more, { key: 'F10', shiftKey: true })
    expect(menuRows()).toContain(t('canvas.editText'))
  })

  it('Insert emoji… puts the picked one in the card, and the picker goes', async () => {
    const { beta } = await openBoard()
    select(beta)
    expect(screen.queryByRole('button', { name: 'mushroom' })).toBeNull()
    fireEvent.keyDown(viewport(), { key: 'F10', shiftKey: true })

    fireEvent.click(menuRow(t('contextMenu.insertEmoji')))
    await waitFor(() => expect(getActiveEditor()).not.toBeNull())
    fireEvent.click(await screen.findByRole('button', { name: 'mushroom' }))

    await waitFor(() =>
      expect(cardOf(beta).querySelector('.ProseMirror > p')?.textContent).toBe('Beta🍄'),
    )
    await waitFor(() => expect(screen.queryByRole('button', { name: 'mushroom' })).toBeNull())
  })

  it('Insert emoji… goes where the card was right-clicked', async () => {
    const { alpha, beta } = await openBoard()
    const text = screen.getByText('Beta').firstChild as Text
    document.caretPositionFromPoint = () => ({
      offsetNode: text,
      offset: 2,
      getClientRect: () => null,
    })
    try {
      fireEvent.contextMenu(screen.getByText('Beta'))
    } finally {
      Reflect.deleteProperty(document, 'caretPositionFromPoint')
    }
    expect(cardOf(alpha).hasAttribute('data-selected')).toBe(false)

    fireEvent.click(menuRow(t('contextMenu.insertEmoji')))
    await waitFor(() => expect(getActiveEditor()).not.toBeNull())
    fireEvent.click(await screen.findByRole('button', { name: 'mushroom' }))

    await waitFor(() =>
      expect(cardOf(beta).querySelector('.ProseMirror > p')?.textContent).toBe('Be🍄ta'),
    )
  })

  it('Edit text opens the editor in the card', async () => {
    const { beta } = await openBoard()
    select(beta)
    fireEvent.keyDown(viewport(), { key: 'F10', shiftKey: true })

    fireEvent.click(menuRow(t('canvas.editText')))

    await waitFor(() => {
      const dom = cardOf(beta).querySelector('.ProseMirror')
      expect(dom).not.toBeNull()
      expect(document.activeElement).toBe(dom)
    })
  })

  it('Open in Blocks view, where the page offers it, sits before Copy block link and names the card', async () => {
    const openInOutline = vi.fn()
    const { alpha, container } = await openBoard(undefined, openInOutline)
    select(alpha)
    fireEvent.keyDown(viewport(), { key: 'F10', shiftKey: true })

    expect(menuRows()).toEqual([
      t('canvas.editText'),
      t('contextMenu.insertEmoji'),
      t('canvas.connectTo'),
      t('canvas.connections'),
      t('canvas.openInOutline'),
      t('palette.actionCopyBlockLink'),
      t('action.delete'),
    ])
    expect(await axe(container)).toHaveNoViolations()
    fireEvent.click(menuRow(t('canvas.openInOutline')))

    expect(openInOutline.mock.calls).toEqual([[alpha]])
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: t('canvas.moreActions') })).toBeNull(),
    )
  })

  it('Open in Blocks view is not offered for several cards', async () => {
    const { alpha, beta } = await openBoard(undefined, vi.fn())
    select(alpha)
    select(beta, { shiftKey: true })
    fireEvent.keyDown(viewport(), { key: 'F10', shiftKey: true })

    expect(menuRows()).toEqual([t('action.delete')])
  })

  it('Copy block link copies the card’s reference, and the canvas has its keys back', async () => {
    const { alpha } = await openBoard()
    select(alpha)
    fireEvent.keyDown(viewport(), { key: 'F10', shiftKey: true })

    fireEvent.click(menuRow(t('palette.actionCopyBlockLink')))

    expect(vi.mocked(writeText).mock.calls).toEqual([[`((${alpha}))`]])
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t('palette.copyLinkSuccess')))
    await waitFor(() => expect(document.activeElement).toBe(viewport()))
  })

  it('Copy block link that cannot reach the clipboard says so, and logs why', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const { alpha } = await openBoard()
    const denied = new Error('denied')
    vi.mocked(writeText).mockRejectedValueOnce(denied)
    select(alpha)
    fireEvent.keyDown(viewport(), { key: 'F10', shiftKey: true })

    fireEvent.click(menuRow(t('palette.actionCopyBlockLink')))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('palette.copyFailed')))
    expect(warn).toHaveBeenCalledWith(
      'CanvasView',
      'Failed to copy the card’s link',
      { id: alpha },
      denied,
    )
  })

  it('Delete sends the selected card to the Trash', async () => {
    const { alpha, beta } = await openBoard()
    select(alpha)
    fireEvent.keyDown(viewport(), { key: 'F10', shiftKey: true })

    // Its hint says what else goes to the Trash.
    expect(menuRow(t('action.delete'))).toHaveAccessibleDescription(t('canvas.deleteHint'))
    fireEvent.click(menuRow(t('action.delete')))

    await waitFor(() =>
      expect(screen.queryAllByTestId('canvas-card').map((c) => c.dataset['cardId'])).toEqual([
        beta,
      ]),
    )
    expect(screen.queryByRole('toolbar')).toBeNull()
  })
})

describe('CanvasView selection toolbar: placement', () => {
  /** Give the toolbar a `w` × `h` box; the test DOM gives it none. */
  function sizeToolbar(w: number, h: number): void {
    const size = (el: HTMLElement, px: number) =>
      el.dataset['testid'] === 'canvas-toolbar' ? px : 0
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return size(this, w)
    })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return size(this, h)
    })
  }
  const placed = () => toolbar().style.transform

  afterEach(() => vi.restoreAllMocks())

  // The board opens at 100 %, centred in the 1,000 × 600 viewport; the toolbar stands off the
  // card by its dots' reach (32) and a gap (8).
  it('sits above the selection, clear of its dots, at its left edge', async () => {
    sizeToolbar(300, 40)
    // Alpha and Beta span 640 × 120: Alpha's top left is drawn at (180, 240).
    const { alpha } = await openBoard()

    select(alpha)

    expect(placed()).toBe('translate(180px, 160px)')
  })

  it('goes below a selection with no room above it, clear of its dots', async () => {
    sizeToolbar(300, 60)
    // Alpha and Gamma span 240 × 420: Alpha is drawn at (380, 90), Gamma at (380, 390).
    const { pageId, ids } = seedCanvas([
      ['Alpha', '[0,0,240,120]'],
      ['Gamma', '[0,300,240,120]'],
    ])
    render(
      <PageBlockStoreProvider pageId={pageId}>
        <CanvasView pageId={pageId} pageTitle="Board" />
      </PageBlockStoreProvider>,
    )
    await waitFor(() => expect(screen.queryAllByTestId('canvas-card')).toHaveLength(2))
    const [alpha = '', gamma = ''] = ids

    select(alpha)
    expect(placed()).toBe('translate(380px, 250px)')
    select(gamma)
    expect(placed()).toBe('translate(380px, 290px)')
  })

  it('stays inside the viewport', async () => {
    sizeToolbar(900, 700)
    const { alpha } = await openBoard()

    select(alpha)

    expect(placed()).toBe('translate(92px, 8px)')
  })
})
