/**
 * Turning a page into a canvas from the page header: the menu's checkable Canvas row,
 * offered on a page but not on a journal day or a tag; Ctrl+E between the canvas and the outline;
 * and the phone's *Page actions* rows that stand in for the Canvas | Blocks | Page switch.
 * Through the real header, switch and canvas over the mock backend; the block tree is stubbed by
 * one that only loads the page's blocks.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { heldDuring } from '@/__tests__/helpers/undo-holds'
import {
  SCOPE,
  seedBlock,
  seedCanvas,
  seedPlainPage,
  setText,
  sizeCanvasViewport,
  storedRect,
  withBackend,
} from '@/components/canvas/__tests__/canvas-fixtures'
import { PageEditor } from '@/components/pages/PageEditor'
import { useIsTouch } from '@/hooks/useIsTouch'
import { announce } from '@/lib/announcer'
import type { CanvasWrite, PropertyRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { PREFERENCES, removePreference, writePreference } from '@/lib/preferences'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { useBlockStore } from '@/stores/blocks'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'
import { allUndoHolds } from '@/stores/undo-holds'

vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: vi.fn(() => false) }))
vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))
vi.mock('@/components/editor/BlockTree', async () => {
  const { useEffect } = await import('react')
  const { usePageBlockStore, usePageBlockStoreApi } = await import('@/stores/page-blocks')
  return {
    // Reads the page's blocks into its store, as the tree does.
    BlockTree: () => {
      const store = usePageBlockStoreApi()
      const count = usePageBlockStore((s) => s.blocks.length)
      useEffect(() => void store.getState().load(), [store])
      return <div data-testid="block-tree" data-count={count} />
    },
  }
})
vi.mock('@/components/pages/TagNotesSection', () => ({
  TagNotesSection: () => <div data-testid="tag-notes" />,
}))
vi.mock('@/components/pages/TaggedItemsSection', () => ({ TaggedItemsSection: () => null }))
vi.mock('@/components/pages/TagPropertiesSection', () => ({ TagPropertiesSection: () => null }))
vi.mock('@/components/pages/ReferencingSections', () => ({ ReferencingSections: () => null }))
vi.mock('@/components/backlinks/LinkedReferences', () => ({ LinkedReferences: () => null }))
vi.mock('@/components/backlinks/UnlinkedReferences', () => ({ UnlinkedReferences: () => null }))
vi.mock('@/components/backlinks/OutgoingLinks', () => ({ OutgoingLinks: () => null }))
vi.mock('@/components/pages/PagesTreeSection', () => ({ PagesTreeSection: () => null }))
vi.mock('@/components/agenda/DuePanel', () => ({ DuePanel: () => null }))
vi.mock('@/components/agenda/DonePanel', () => ({ DonePanel: () => null }))
/** A batch cap lower than the backend's, for the test that must seed one block past it. */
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

const canvas = () => screen.queryByRole('application')
const outline = () => screen.queryByTestId('block-tree')
const cardTexts = () => screen.queryAllByTestId('canvas-card').map((el) => el.textContent)
const radio = (name: string) => screen.getByRole('radio', { name })
const undoStack = (pageId: string) => useUndoStore.getState().pages.get(pageId)?.undoStack ?? []

function storedMarker(pageId: string): string | null {
  const rows = dispatch('get_properties', { blockId: pageId }) as PropertyRow[]
  return rows.find((row) => row.key === 'canvas')?.value_text ?? null
}

async function openPageActions(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(screen.getByRole('button', { name: t('pageHeader.pageActions') }))
  return screen.findByRole('menu', { name: t('pageHeader.pageActions') })
}

const canvasRow = (menu: HTMLElement) =>
  within(menu).queryByRole('menuitemcheckbox', { name: t('pageHeader.canvas') })

let restoreViewport = (): void => {}

beforeEach(() => {
  restoreViewport = sizeCanvasViewport()
  removePreference(PREFERENCES.editMode)
  seedBlocks()
  useSpaceStore.setState({ currentSpaceId: SCOPE.space_id })
  useBlockStore.setState({ focusedBlockId: null })
  useUndoStore.setState({ pages: new Map() })
  vi.mocked(announce).mockClear()
  vi.mocked(invoke).mockImplementation(async (cmd, args) => dispatch(cmd, args))
})

afterEach(() => {
  restoreViewport()
  lowCap.value = null
})

describe('the Canvas row of the page header menu (#7214)', () => {
  it('turns a page into a canvas: the marker and a grid rect for each unplaced block, in one undo step', async () => {
    const user = userEvent.setup()
    const pageId = seedPlainPage('Plain')
    const placed = seedBlock(pageId, 'Placed')
    const bad = seedBlock(pageId, 'Bad rect')
    const fresh = seedBlock(pageId, 'Fresh')
    setText(placed, 'canvas_rect', '[100,50,240,120]')
    setText(bad, 'canvas_rect', 'nope')
    render(<PageEditor pageId={pageId} title="Plain" />)
    await waitFor(() => expect(outline()).toHaveAttribute('data-count', '3'))

    const menu = await openPageActions(user)
    const row = canvasRow(menu)
    expect(row).toHaveAttribute('aria-checked', 'false')
    expect(await axe(menu)).toHaveNoViolations()
    await user.click(row as HTMLElement)

    expect(await screen.findByRole('application')).toBeInTheDocument()
    expect(cardTexts()).toEqual(['Placed', 'Bad rect', 'Fresh'])
    expect(outline()).not.toBeInTheDocument()
    expect(storedMarker(pageId)).toBe('true')
    // The placed card keeps its rect; the others take the grid right of it, in outline order.
    expect([storedRect(placed), storedRect(bad), storedRect(fresh)]).toEqual([
      '[100,50,240,120]',
      '[380,50,240,120]',
      '[660,50,240,120]',
    ])
    expect(undoStack(pageId)).toHaveLength(1)
    expect(announce).toHaveBeenCalledWith(t('canvas.turnedOn'))

    await act(async () => {
      await useUndoStore.getState().undo(pageId)
    })
    expect(storedMarker(pageId)).toBeNull()
    expect([storedRect(placed), storedRect(bad), storedRect(fresh)]).toEqual([
      '[100,50,240,120]',
      'nope',
      null,
    ])
  })

  it('turns a canvas back into a page, removing only the marker, in one undo step', async () => {
    const user = userEvent.setup()
    const { pageId, ids } = seedCanvas([
      ['Alpha', '[0,300,240,120]'],
      ['Beta', '[280,0,240,120]'],
    ])
    render(<PageEditor pageId={pageId} title="Board" />)
    await screen.findByRole('application')

    const menu = await openPageActions(user)
    const row = canvasRow(menu)
    expect(row).toHaveAttribute('aria-checked', 'true')
    await user.click(row as HTMLElement)

    expect(await screen.findByTestId('block-tree')).toBeInTheDocument()
    expect(canvas()).not.toBeInTheDocument()
    expect(storedMarker(pageId)).toBeNull()
    expect(ids.map(storedRect)).toEqual(['[0,300,240,120]', '[280,0,240,120]'])
    expect(undoStack(pageId)).toHaveLength(1)
    expect(announce).toHaveBeenCalledWith(t('canvas.turnedOff'))

    await act(async () => {
      await useUndoStore.getState().undo(pageId)
    })
    expect(storedMarker(pageId)).toBe('true')
  })

  it('an undo pressed before the page is a canvas waits for it', async () => {
    const user = userEvent.setup()
    const pageId = seedPlainPage('Plain')
    seedBlock(pageId, 'Fresh')
    render(<PageEditor pageId={pageId} title="Plain" />)
    await waitFor(() => expect(outline()).toHaveAttribute('data-count', '1'))
    const read = heldDuring(vi.mocked(invoke), 'get_batch_properties')
    const written = heldDuring(vi.mocked(invoke), 'set_canvas_properties')
    await user.click(canvasRow(await openPageActions(user)) as HTMLElement)
    expect(await screen.findByRole('application')).toBeInTheDocument()

    expect([read[0], ...written]).toEqual([true, true])
    await waitFor(() => expect(allUndoHolds()).toEqual([]))
  })

  it('past one call’s cap, places what one call holds and leaves the rest unplaced', async () => {
    // Every step costs time per block, and 5,000 of them outlast the timeout under load.
    lowCap.value = 3
    const user = userEvent.setup()
    const pageId = seedPlainPage('Long')
    const ids = Array.from({ length: MAX_BATCH_BLOCK_IDS + 1 }, (_, i) =>
      seedBlock(pageId, `B${i}`),
    )
    const sent: CanvasWrite[][] = []
    withBackend((cmd, args) => {
      if (cmd === 'set_canvas_properties') sent.push((args as { writes: CanvasWrite[] }).writes)
    })
    render(<PageEditor pageId={pageId} title="Long" />)
    await waitFor(() => expect(outline()).toHaveAttribute('data-count', String(ids.length)))

    await user.click(canvasRow(await openPageActions(user)) as HTMLElement)

    expect(await screen.findByRole('application')).toBeInTheDocument()
    expect(sent).toHaveLength(1)
    const [writes = []] = sent
    expect(writes[0]).toEqual({ blockId: pageId, key: 'canvas', value: 'true' })
    const rects = writes.slice(1)
    expect(rects).toHaveLength(MAX_BATCH_BLOCK_IDS - 1)
    expect(rects.every((write) => write.key === 'canvas_rect')).toBe(true)
    expect(storedMarker(pageId)).toBe('true')
    expect(ids.filter((id) => storedRect(id) !== null)).toHaveLength(MAX_BATCH_BLOCK_IDS - 1)
  })

  it('a refused write says why and changes nothing', async () => {
    const user = userEvent.setup()
    const pageId = seedPlainPage('Plain')
    const block = seedBlock(pageId, 'Only')
    withBackend((cmd) =>
      cmd === 'set_canvas_properties'
        ? Promise.reject({ kind: 'database', message: 'disk full' })
        : undefined,
    )
    render(<PageEditor pageId={pageId} title="Plain" />)
    await waitFor(() => expect(outline()).toHaveAttribute('data-count', '1'))

    await user.click(canvasRow(await openPageActions(user)) as HTMLElement)

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(t('canvas.turnOnFailed', { reason: 'disk full' })),
    )
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(outline()).toBeInTheDocument()
    expect(canvas()).not.toBeInTheDocument()
    expect(storedMarker(pageId)).toBeNull()
    expect(storedRect(block)).toBeNull()
    expect(undoStack(pageId)).toHaveLength(0)
    expect(announce).not.toHaveBeenCalledWith(t('canvas.turnedOn'))
    expect(canvasRow(await openPageActions(user))).toHaveAttribute('aria-checked', 'false')
  })

  it('is not offered on a journal day', async () => {
    const user = userEvent.setup()
    const pageId = seedPlainPage('2026-12-03')
    render(<PageEditor pageId={pageId} title="2026-12-03" />)
    await screen.findByTestId('block-tree')

    const menu = await openPageActions(user)
    // The page's type is in: Edit as Markdown waits for it too.
    expect(within(menu).getByRole('menuitem', { name: t('pageSource.edit') })).toBeInTheDocument()
    expect(canvasRow(menu)).not.toBeInTheDocument()
  })

  it('is not offered on a tag', async () => {
    const user = userEvent.setup()
    render(<PageEditor pageId={SEED_IDS.TAG_WORK} title="work" />)
    await screen.findByTestId('tag-notes')

    expect(canvasRow(await openPageActions(user))).not.toBeInTheDocument()
  })
})

describe('Ctrl+E on a canvas page (#7214)', () => {
  it('goes between the canvas and the outline in the device’s mode, and the palette’s command does too', async () => {
    writePreference(PREFERENCES.editMode, 'blocks')
    const { pageId } = seedCanvas([['Alpha'], ['Beta']])
    render(<PageEditor pageId={pageId} title="Board" />)
    await screen.findByRole('application')

    fireEvent.keyDown(document, { key: 'e', ctrlKey: true })
    expect(await screen.findByTestId('block-tree')).toBeInTheDocument()
    expect(canvas()).not.toBeInTheDocument()
    expect(radio(t('pageMode.blocks'))).toHaveAttribute('aria-checked', 'true')

    fireEvent.keyDown(document, { key: 'e', ctrlKey: true })
    expect(await screen.findByRole('application')).toBeInTheDocument()
    expect(radio(t('pageMode.canvas'))).toHaveAttribute('aria-checked', 'true')

    act(() => {
      window.dispatchEvent(new CustomEvent('agaric:togglePageMode'))
    })
    expect(await screen.findByTestId('block-tree')).toBeInTheDocument()
  })

  it('goes to Page where Page is the device’s mode', async () => {
    writePreference(PREFERENCES.editMode, 'page')
    const { pageId } = seedCanvas([['Alpha'], ['Beta']])
    render(<PageEditor pageId={pageId} title="Board" />)
    await screen.findByRole('application')

    fireEvent.keyDown(document, { key: 'e', ctrlKey: true })
    await waitFor(() => expect(canvas()).not.toBeInTheDocument())
    expect(radio(t('pageMode.page'))).toHaveAttribute('aria-checked', 'true')
  })

  it('on a page that is no canvas, still switches Blocks and Page', async () => {
    const pageId = seedPlainPage('Plain')
    seedBlock(pageId, 'Only')
    render(<PageEditor pageId={pageId} title="Plain" />)
    await screen.findByTestId('block-tree')

    fireEvent.keyDown(document, { key: 'e', ctrlKey: true })
    await waitFor(() => expect(radio(t('pageMode.page'))).toHaveAttribute('aria-checked', 'true'))
  })
})

describe('a canvas page’s Page actions on a phone (#7214)', () => {
  const desktopWidth = window.innerWidth
  const setDevice = (touch: boolean, width: number): void => {
    vi.mocked(useIsTouch).mockReturnValue(touch)
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  }
  beforeEach(() => setDevice(true, 390))
  afterEach(() => setDevice(false, desktopWidth))

  it('on the canvas names the outline; on the outline offers the canvas beside the mode row', async () => {
    const user = userEvent.setup()
    const { pageId } = seedCanvas([['Alpha'], ['Beta']])
    render(<PageEditor pageId={pageId} title="Board" />)
    await screen.findByRole('application')

    let menu = await openPageActions(user)
    expect(
      within(menu).queryByRole('menuitem', { name: t('pageMode.viewAsCanvas') }),
    ).not.toBeInTheDocument()
    expect(
      within(menu).queryByRole('menuitem', { name: t('pageMode.editAsPage') }),
    ).not.toBeInTheDocument()
    await user.click(within(menu).getByRole('menuitem', { name: t('pageMode.editAsBlocks') }))
    expect(await screen.findByTestId('block-tree')).toBeInTheDocument()
    expect(canvas()).not.toBeInTheDocument()

    menu = await openPageActions(user)
    expect(within(menu).getByRole('menuitem', { name: t('pageMode.editAsPage') })).toBeVisible()
    expect(await axe(menu)).toHaveNoViolations()
    await user.click(within(menu).getByRole('menuitem', { name: t('pageMode.viewAsCanvas') }))
    expect(await screen.findByRole('application')).toBeInTheDocument()
    expect(cardTexts()).toEqual(['Alpha', 'Beta'])
  })
})
