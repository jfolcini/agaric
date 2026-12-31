import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { useBlockPageHistory } from '@/components/block-tree/use-block-page-history'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { useBlockStore } from '@/stores/blocks'
import { useNavigationStore } from '@/stores/navigation'
import { createPageBlockStore } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

const performPageUndo = vi.fn(async (_pageId: string) => true)
const performPageRedo = vi.fn(async (_pageId: string) => true)
vi.mock('@/hooks/useUndoShortcuts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useUndoShortcuts')>()),
  performPageUndo: (pageId: string) => performPageUndo(pageId),
  performPageRedo: (pageId: string) => performPageRedo(pageId),
}))

function makeHandle(blockId: string): RovingEditorHandle {
  return {
    editor: null,
    mount: vi.fn(),
    updateListMarker: vi.fn(),
    unmount: vi.fn(() => null),
    activeBlockId: blockId,
    getMarkdown: vi.fn(() => ''),
    splitAtCaret: vi.fn(() => null),
    originalMarkdown: '',
    setOnUpdate: vi.fn(),
    markCommitted: vi.fn(),
    storedMarkdown: '',
    readAsTyped: vi.fn(),
    mountCount: 0,
  }
}

function renderPageHistory(
  handle: RovingEditorHandle,
  edit: (blockId: string, content: string) => Promise<boolean> = vi.fn(),
  visibleIds = ['A'],
) {
  const pageStore = createPageBlockStore('PAGE_1')
  pageStore.setState({ blocks: [makeBlock({ id: 'A', content: 'restored' })] })
  pageStore.setState({ blocksById: new Map(pageStore.getState().blocks.map((b) => [b.id, b])) })
  const { result } = renderHook(() =>
    useBlockPageHistory({
      rovingEditorRef: { current: handle },
      rootParentId: 'PAGE_1',
      pageStore,
      visibleIdsRef: { current: visibleIds },
      preserveEmptyBlockIdsRef: { current: new Set<string>() },
      edit,
      splitBlock: vi.fn(),
    }),
  )
  return { current: result.current, pageStore }
}

beforeEach(() => {
  vi.clearAllMocks()
  useBlockStore.setState({ focusedBlockId: 'A' })
})

describe('useBlockPageHistory (#6556)', () => {
  it('runs the page undo for the page and puts the editor back on the block', async () => {
    useNavigationStore.setState({ currentView: 'page-editor' })
    const handle = makeHandle('A')
    const pageHistory = renderPageHistory(handle)

    let took = false
    act(() => {
      took = pageHistory.current('undo')
    })

    expect(took).toBe(true)
    await waitFor(() =>
      expect(handle.mount).toHaveBeenCalledWith('A', 'restored', expect.anything()),
    )
    expect(performPageUndo.mock.calls).toEqual([['PAGE_1']])
    expect(performPageRedo).not.toHaveBeenCalled()
    expect(useBlockStore.getState().focusedBlockId).toBe('A')
  })

  it('makes no tag of saved text it is about to take back', async () => {
    useNavigationStore.setState({ currentView: 'page-editor' })
    const handle = makeHandle('A')
    handle.originalMarkdown = 'loaded'
    handle.storedMarkdown = 'see #project'
    vi.mocked(handle.unmount).mockReturnValue('see #project')
    const edit = vi.fn(async () => true)
    const pageHistory = renderPageHistory(handle, edit)

    act(() => {
      pageHistory.current('undo')
    })

    await waitFor(() => expect(handle.mount).toHaveBeenCalled())
    expect(edit).not.toHaveBeenCalled()
    expect(handle.readAsTyped).not.toHaveBeenCalled()
  })

  it.each(['see #project', '- [ ] see #project'])(
    'makes no tag of unsaved text the undo takes back: %s',
    async (typed) => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE' })
      const handle = makeHandle('A')
      handle.originalMarkdown = 'loaded'
      handle.storedMarkdown = 'loaded'
      vi.mocked(handle.unmount).mockReturnValue(typed)
      const edit = vi.fn(async () => true)
      const pageHistory = renderPageHistory(handle, edit)

      act(() => {
        pageHistory.current('undo')
      })

      await waitFor(() => expect(handle.mount).toHaveBeenCalled())
      expect(edit).toHaveBeenCalledExactlyOnceWith('A', typed, { baseText: 'loaded' })
      expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual([])
      expect(performPageUndo).toHaveBeenCalledOnce()
      expect(handle.readAsTyped).not.toHaveBeenCalled()
    },
  )

  it('reads unsaved text with a tag as typed when the undo leaves it as it was', async () => {
    const handle = makeHandle('A')
    handle.originalMarkdown = 'loaded'
    handle.storedMarkdown = 'loaded'
    vi.mocked(handle.unmount).mockReturnValue('#restored')
    const { current: pageHistory, pageStore } = renderPageHistory(
      handle,
      vi.fn(async () => true),
    )
    const block = makeBlock({ id: 'A', content: '#restored' })
    pageStore.setState({ blocks: [block], blocksById: new Map([['A', block]]) })

    act(() => {
      pageHistory('undo')
    })

    await waitFor(() => expect(handle.readAsTyped).toHaveBeenCalledExactlyOnceWith('loaded'))
  })

  it.each(['undo', 'redo'] as const)(
    'still reads saved text as typed when the %s leaves it as it was',
    async (direction) => {
      useNavigationStore.setState({ currentView: 'page-editor' })
      const handle = makeHandle('A')
      handle.originalMarkdown = 'loaded'
      handle.storedMarkdown = 'restored'
      vi.mocked(handle.unmount).mockReturnValue('restored')
      const pageHistory = renderPageHistory(handle)

      act(() => {
        pageHistory.current(direction)
      })

      await waitFor(() => expect(handle.readAsTyped).toHaveBeenCalledWith('loaded'))
      expect(vi.mocked(handle.mount).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(handle.readAsTyped).mock.invocationCallOrder[0] as number,
      )
    },
  )

  it('keeps the typed text and undoes nothing when its save fails', async () => {
    useNavigationStore.setState({ currentView: 'page-editor' })
    const handle = makeHandle('A')
    handle.originalMarkdown = 'loaded'
    vi.mocked(handle.unmount).mockReturnValue('typed')
    const pageHistory = renderPageHistory(handle, async () => false)

    act(() => {
      pageHistory.current('undo')
    })

    await waitFor(() => expect(handle.mount).toHaveBeenCalledWith('A', 'typed'))
    // Baseline back to the loaded text, so the editor still counts the typing as unsaved.
    expect(handle.markCommitted).toHaveBeenCalledWith('loaded')
    expect(performPageUndo).not.toHaveBeenCalled()
    expect(useBlockStore.getState().focusedBlockId).toBe('A')
  })

  it.each(['undo', 'redo'] as const)(
    'in the journal, runs the page %s for the page the block is on (#6541)',
    async (direction) => {
      useNavigationStore.setState({ currentView: 'journal' })
      const handle = makeHandle('A')
      const pageHistory = renderPageHistory(handle)

      let took = false
      act(() => {
        took = pageHistory.current(direction)
      })

      expect(took).toBe(true)
      await waitFor(() =>
        expect(handle.mount).toHaveBeenCalledWith('A', 'restored', expect.anything()),
      )
      const ran = direction === 'undo' ? performPageUndo : performPageRedo
      expect(ran.mock.calls).toEqual([['PAGE_1']])
    },
  )

  it.each([
    ['one ', { textOffset: 4, bias: 'before' }],
    ['', { textOffset: 0, bias: 'after' }],
  ])('puts the caret where a row of "%s" took back the text split off it', async (above, at) => {
    useNavigationStore.setState({ currentView: 'page-editor' })
    const handle = makeHandle('B')
    const blocks = (contents: Record<string, string>) => {
      const rows = Object.entries(contents).map(([id, content]) => makeBlock({ id, content }))
      return { blocks: rows, blocksById: new Map(rows.map((b) => [b.id, b])) }
    }
    const { current: pageHistory, pageStore } = renderPageHistory(handle, undefined, ['A', 'B'])
    pageStore.setState(blocks({ A: above, B: 'two' }))
    performPageUndo.mockImplementationOnce(async () => {
      pageStore.setState(blocks({ A: `${above}two` }))
      return true
    })

    act(() => {
      pageHistory('undo')
    })

    await waitFor(() =>
      expect(handle.mount).toHaveBeenCalledWith('A', `${above}two`, { cursorPlacement: at }),
    )
  })
})
