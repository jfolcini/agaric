/**
 * Tests for useBlockPaste: cut and paste of a block selection.
 */

import { invoke } from '@tauri-apps/api/core'
import { fireEvent, renderHook, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { makeBlock } from '@/__tests__/fixtures'
import { deleteResp, stubInvoke } from '@/__tests__/helpers/invoke'
import { useBlockPaste } from '@/components/block-tree/use-block-paste'
import { t } from '@/lib/i18n'
import { useBlockStore } from '@/stores/blocks'
import { createPageBlockStore, type PageBlockState } from '@/stores/page-blocks'

const mockWriteText = vi.fn<(text: string) => Promise<void>>()
const mockReadText = vi.fn<() => Promise<string>>()
const mockedInvoke = vi.mocked(invoke)
vi.mock('@/lib/clipboard', () => ({
  writeText: (text: string) => mockWriteText(text),
  readText: () => mockReadText(),
}))

type PageStore = StoreApi<PageBlockState>
const mountedStores = vi.hoisted(() => [] as PageStore[])
vi.mock('@/stores/page-blocks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/page-blocks')>()),
  forEachPageStore: (fn: (pageId: string, store: PageStore) => void) =>
    mountedStores.forEach((store, i) => fn(`PAGE_${i}`, store)),
}))

/** A page store holding `rows`, its cut and paste actions spied. */
function makePageStore(rows: { id: string; depth?: number; parent_id?: string }[]) {
  const store = createPageBlockStore('PAGE_1')
  const blocks = rows.map((r) => makeBlock({ depth: 0, ...r }))
  const removeMany = vi.fn().mockResolvedValue({ failed: [], affectedPageIds: [], opRefs: [] })
  const pasteBlocks = vi.fn().mockResolvedValue([])
  store.setState({
    blocks,
    blocksById: new Map(blocks.map((b) => [b.id, b])),
    removeMany,
    pasteBlocks,
  })
  return Object.assign(store, { __removeMany: removeMany, __pasteBlocks: pasteBlocks })
}

/** The hook mounted over blocks A (with child A1) and B, `selected` selected. */
function setup(selected: string[]) {
  const pageStore = makePageStore([
    { id: 'A' },
    { id: 'A1', depth: 1, parent_id: 'A' },
    { id: 'B' },
  ])
  const clearSelected = vi.fn()
  useBlockStore.setState({ selectedBlockIds: selected })
  renderHook(() => useBlockPaste(pageStore, clearSelected))
  return { pageStore, clearSelected }
}

const SOURCE = '- alpha\n  - alpha-child\n- beta\n'

/** `get_blocks_source` answers `text`, recording each request. */
function stubSource(text: string | Error = SOURCE) {
  const requests: unknown[] = []
  stubInvoke(mockedInvoke, {
    get_blocks_source: (args) => {
      requests.push(args)
      return text instanceof Error ? Promise.reject(text) : text
    },
  })
  return requests
}

beforeEach(() => {
  vi.clearAllMocks()
  mockWriteText.mockReset()
  mockWriteText.mockResolvedValue(undefined)
  mockReadText.mockResolvedValue('')
  useBlockStore.setState({
    focusedBlockId: null,
    selectedBlockIds: [],
    selectionAnchorId: null,
    selectionFocusId: null,
  })
  mountedStores.length = 0
})

describe('useBlockPaste', () => {
  it('Ctrl+X removes the selection roots and clears the selection only once the write resolves', async () => {
    const requests = stubSource()
    let finishWrite: () => void = () => {}
    mockWriteText.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishWrite = resolve
        }),
    )
    const { pageStore, clearSelected } = setup(['A', 'A1', 'B'])

    fireEvent.keyDown(document, { key: 'x', ctrlKey: true })
    await waitFor(() => expect(mockWriteText).toHaveBeenCalledWith(SOURCE))
    expect(pageStore.__removeMany).not.toHaveBeenCalled()

    finishWrite()
    // Only the roots A and B are copied and removed, in one batch (A1 cascades with A).
    await waitFor(() => expect(pageStore.__removeMany).toHaveBeenCalledTimes(1))
    expect(requests).toEqual([{ blockIds: ['A', 'B'], withChildren: true }])
    expect(pageStore.__removeMany.mock.calls).toEqual([[['A', 'B']]])
    expect(clearSelected).toHaveBeenCalledTimes(1)
  })

  it('Ctrl+X deletes the roots through one batch delete on the real store, not a delete per root', async () => {
    const pageStore = createPageBlockStore('PAGE_1')
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'A', depth: 0 }),
        makeBlock({ id: 'A1', parent_id: 'A', depth: 1 }),
        makeBlock({ id: 'B', depth: 0 }),
      ],
    })
    const batches: unknown[] = []
    const singles: unknown[] = []
    stubInvoke(mockedInvoke, {
      get_blocks_source: () => SOURCE,
      delete_blocks_by_ids: (args) => {
        batches.push(args['blockIds'])
        return {
          deleted_count: 3,
          affected_page_ids: [],
          deleted_at: 1,
          op_refs: [{ device_id: 'dev1', seq: 1 }],
        }
      },
      delete_block: (args) => {
        singles.push(args['blockId'])
        return deleteResp(args['blockId'] as string)
      },
    })
    useBlockStore.setState({ selectedBlockIds: ['A', 'A1', 'B'] })
    renderHook(() => useBlockPaste(pageStore, vi.fn()))

    fireEvent.keyDown(document, { key: 'x', ctrlKey: true })

    await waitFor(() => expect(pageStore.getState().blocks).toEqual([]))
    expect(batches).toEqual([['A', 'B']])
    expect(singles).toEqual([])
  })

  it('Ctrl+X says how many roots it could not delete', async () => {
    stubSource()
    const { pageStore } = setup(['A', 'B'])
    pageStore.__removeMany.mockResolvedValue({ failed: ['B'], affectedPageIds: [], opRefs: [] })

    fireEvent.keyDown(document, { key: 'x', ctrlKey: true })

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        t('blockTree.deleteFailedMessage', { failCount: 1, totalCount: 2 }),
      ),
    )
  })

  it('Ctrl+X does NOT remove blocks when the clipboard write fails (no silent destruction)', async () => {
    stubSource()
    mockWriteText.mockRejectedValue(new Error('wayland clipboard unavailable'))
    const { pageStore, clearSelected } = setup(['A', 'B'])

    fireEvent.keyDown(document, { key: 'x', ctrlKey: true })

    // The failure surfaces as a toast…
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('palette.copyFailed')))
    expect(mockWriteText).toHaveBeenCalledWith(SOURCE)
    // …and the cut is aborted: blocks intact, selection kept.
    expect(pageStore.__removeMany).not.toHaveBeenCalled()
    expect(clearSelected).not.toHaveBeenCalled()
  })

  it('Ctrl+X does NOT write or remove when the backend render fails', async () => {
    stubSource(new Error('pool closed'))
    const { pageStore } = setup(['A'])

    fireEvent.keyDown(document, { key: 'x', ctrlKey: true })

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('palette.copyFailed')))
    expect(mockWriteText).not.toHaveBeenCalled()
    expect(pageStore.__removeMany).not.toHaveBeenCalled()
  })

  it('Ctrl+X removes nothing when the render is empty (nothing to copy)', async () => {
    const requests = stubSource('')
    const { pageStore } = setup(['A'])

    fireEvent.keyDown(document, { key: 'x', ctrlKey: true })

    await waitFor(() => expect(requests).toHaveLength(1))
    await Promise.resolve()
    expect(mockWriteText).not.toHaveBeenCalled()
    expect(pageStore.__removeMany).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('Ctrl+V surfaces a toast when the clipboard read fails', async () => {
    mockReadText.mockRejectedValue(new Error('denied'))
    const { pageStore } = setup(['A'])

    fireEvent.keyDown(document, { key: 'v', ctrlKey: true })

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('error.pasteBlocksFailed')))
    expect(pageStore.__pasteBlocks).not.toHaveBeenCalled()
  })

  it('Ctrl+V reads the clipboard and pastes its text after the last selected block', async () => {
    mockReadText.mockResolvedValue('- pasted\n  - nested')
    const { pageStore } = setup(['A', 'B'])

    fireEvent.keyDown(document, { key: 'v', ctrlKey: true })

    // Anchor = last selected owned block (B).
    await waitFor(() =>
      expect(pageStore.__pasteBlocks).toHaveBeenCalledWith('B', {
        kind: 'text',
        text: '- pasted\n  - nested',
      }),
    )
    expect(pageStore.__pasteBlocks).toHaveBeenCalledTimes(1)
  })

  it('leaves both keys to the editor while a block is being edited', () => {
    const { pageStore } = setup(['A'])
    useBlockStore.setState({ focusedBlockId: 'A' })

    fireEvent.keyDown(document, { key: 'x', ctrlKey: true })
    fireEvent.keyDown(document, { key: 'v', ctrlKey: true })

    expect(mockedInvoke).not.toHaveBeenCalled()
    expect(mockReadText).not.toHaveBeenCalled()
    expect(pageStore.__pasteBlocks).not.toHaveBeenCalled()
  })

  describe('a selection across two mounted day trees', () => {
    /**
     * Day 1 holds D1, day 2 holds D2, rendered in that order, both mounted
     * with this hook. The selection is [D1, D2], so day 2 holds the anchor.
     */
    function twoDays() {
      const day1 = makePageStore([{ id: 'D1' }])
      const day2 = makePageStore([{ id: 'D2' }])
      mountedStores.push(day1, day2)
      const rows = document.createElement('div')
      rows.innerHTML = '<div data-block-id="D1"></div><div data-block-id="D2"></div>'
      document.body.append(rows)
      onTestFinished(() => rows.remove())
      const clear1 = vi.fn()
      const clear2 = vi.fn()
      useBlockStore.setState({ selectedBlockIds: ['D1', 'D2'] })
      renderHook(() => useBlockPaste(day1, clear1))
      renderHook(() => useBlockPaste(day2, clear2))
      return { day1, day2, clear1, clear2 }
    }

    it("Ctrl+X removes each day's roots from its own store once the write resolves", async () => {
      stubInvoke(mockedInvoke, {
        get_blocks_source: (args) => `${(args as { blockIds: string[] }).blockIds[0]}\n`,
      })
      const { day1, day2, clear1, clear2 } = twoDays()

      fireEvent.keyDown(document, { key: 'x', ctrlKey: true })

      await waitFor(() => expect(day1.__removeMany).toHaveBeenCalledWith(['D1']))
      expect(mockWriteText.mock.calls).toEqual([['D1\n\nD2\n']])
      expect(day1.__removeMany).toHaveBeenCalledTimes(1)
      expect(day2.__removeMany.mock.calls).toEqual([[['D2']]])
      expect(clear1).not.toHaveBeenCalled()
      expect(clear2).toHaveBeenCalledTimes(1)
    })

    it('Ctrl+X writes and removes nothing when one day fails to render', async () => {
      stubInvoke(mockedInvoke, {
        get_blocks_source: (args) => {
          const [id] = (args as { blockIds: string[] }).blockIds
          return id === 'D2' ? Promise.reject(new Error('pool closed')) : `- ${id}\n`
        },
      })
      const { day1, day2 } = twoDays()

      fireEvent.keyDown(document, { key: 'x', ctrlKey: true })

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('palette.copyFailed')))
      expect(mockWriteText).not.toHaveBeenCalled()
      expect(day1.__removeMany).not.toHaveBeenCalled()
      expect(day2.__removeMany).not.toHaveBeenCalled()
    })

    it('Ctrl+V pastes once, after the anchor in the day that holds it', async () => {
      mockReadText.mockResolvedValue('- pasted')
      const { day1, day2 } = twoDays()

      fireEvent.keyDown(document, { key: 'v', ctrlKey: true })

      await waitFor(() =>
        expect(day2.__pasteBlocks).toHaveBeenCalledWith('D2', { kind: 'text', text: '- pasted' }),
      )
      expect(day2.__pasteBlocks).toHaveBeenCalledTimes(1)
      expect(day1.__pasteBlocks).not.toHaveBeenCalled()
      expect(mockReadText).toHaveBeenCalledTimes(1)
    })
  })
})
