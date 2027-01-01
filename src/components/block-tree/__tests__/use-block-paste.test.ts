/**
 * Tests for useBlockPaste: cut and paste of a block selection.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, renderHook, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { makeBlock } from '@/__tests__/fixtures'
import { deleteResp, stubInvoke } from '@/__tests__/helpers/invoke'
import { openWindowOverPage } from '@/__tests__/helpers/window-over-page'
import { useBlockCopy } from '@/components/block-tree/use-block-copy'
import { pasteFromClipboard, useBlockPaste } from '@/components/block-tree/use-block-paste'
import { copiedForms } from '@/editor/block-clipboard'
import { performPageUndo } from '@/hooks/useUndoShortcuts'
import type { OutsideFile } from '@/lib/bindings'
import { rememberCopy } from '@/lib/clipboard'
import { copyInFlight } from '@/lib/copy-in-flight'
import { installGtkClipboard } from '@/lib/gtk-clipboard'
import { t } from '@/lib/i18n'
import type { MountedIds } from '@/lib/zoom-scope'
import { useBlockStore } from '@/stores/blocks'
import { createPageBlockStore, type PageBlockState } from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'

const mockWriteText = vi.fn<(text: string) => Promise<void>>()
const mockReadText = vi.fn<() => Promise<string>>()
const mockClipboardRead = vi.fn<() => Promise<ClipboardItem[]>>()
Object.defineProperty(navigator, 'clipboard', { value: { read: () => mockClipboardRead() } })
const mockedInvoke = vi.mocked(invoke)
vi.mock('@/lib/clipboard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/clipboard')>()),
  writeCopy: ({ documentText }: { documentText: string }) => mockWriteText(documentText),
  readText: () => mockReadText(),
}))

vi.mock('@/hooks/useUndoShortcuts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useUndoShortcuts')>()),
  performPageUndo: vi.fn(),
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

/** The keys of the tree over `pageStore`, its cut the tree's own. */
function mountKeys(pageStore: PageStore, clearSelected: () => void, rootId: string | null = null) {
  renderHook(() => {
    const { copy, pasteOver } = useBlockCopy({
      pageStore,
      visibleIds: pageStore.getState().blocks.map((b) => b.id) as unknown as MountedIds,
      rovingEditorRef: { current: null },
      editorLoaded: () => Promise.resolve(),
      setFocused: vi.fn(),
      clearSelected,
    })
    useBlockPaste(pageStore, rootId, copy, pasteOver)
  })
}

/** The hook mounted over blocks A (with child A1) and B, `selected` selected. */
function setup(selected: string[], rootId: string | null = null) {
  const pageStore = makePageStore([
    { id: 'A' },
    { id: 'A1', depth: 1, parent_id: 'A' },
    { id: 'B' },
  ])
  mountedStores.push(pageStore)
  const clearSelected = vi.fn()
  useBlockStore.setState({ selectedBlockIds: selected })
  mountKeys(pageStore, clearSelected, rootId)
  return { pageStore, clearSelected }
}

const SOURCE = '- alpha\n  - alpha-child\n- beta\n'

/** The web view's own paste, on a page with no editor focused. */
function pasteEvent(
  data: Record<string, string>,
  target: Element = document.body,
  files: File[] = [],
): Event {
  const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { types: Object.keys(data), getData: (type: string) => data[type] ?? '', files },
  })
  target.dispatchEvent(event)
  return event
}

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
  mockClipboardRead.mockRejectedValue(new Error('not allowed'))
  useBlockStore.setState({
    focusedBlockId: null,
    selectedBlockIds: [],
    selectionAnchorId: null,
    selectionFocusId: null,
  })
  mountedStores.length = 0
})

describe('useBlockPaste', () => {
  it('pastes over a highlight with the clipboard read when no paste event comes, but not under a window', async () => {
    class Transfer {
      data: Record<string, string> = {}
      items = new Set<File>()
      setData(type: string, value: string) {
        this.data[type] = value
      }
    }
    vi.stubGlobal('DataTransfer', Transfer)
    const over = vi.fn((_: DataTransfer) => Promise.resolve())
    const pageStore = makePageStore([{ id: 'A' }])
    const { unmount } = renderHook(() => useBlockPaste(pageStore, null, vi.fn(), () => over))
    mockReadText.mockResolvedValue('words')
    fireEvent.keyDown(document, { key: 'v', ctrlKey: true })
    await waitFor(() => expect(over).toHaveBeenCalledTimes(1))
    expect(over.mock.calls[0]?.[0]).toMatchObject({ data: { 'text/plain': 'words' } })
    // An empty clipboard replaces nothing.
    mockReadText.mockResolvedValue('')
    stubInvoke(mockedInvoke, { read_outside_files: () => [] })
    const reads = mockReadText.mock.calls.length
    fireEvent.keyDown(document, { key: 'v', ctrlKey: true })
    await waitFor(() => expect(mockReadText.mock.calls.length).toBe(reads + 1))
    await act(async () => undefined)
    expect(over).toHaveBeenCalledTimes(1)

    expect(pasteEvent({ 'text/plain': 'more' }).defaultPrevented).toBe(true)
    expect(over).toHaveBeenCalledTimes(2)
    const picture = new File(['x'], 'image.png', { type: 'image/png' })
    expect(pasteEvent({}, document.body, [picture]).defaultPrevented).toBe(true)
    expect(over.mock.calls[2]?.[0]).toMatchObject({ items: new Set([picture]) })
    openWindowOverPage()
    expect(pasteEvent({ 'text/plain': 'more' }).defaultPrevented).toBe(false)
    expect(over).toHaveBeenCalledTimes(3)
    unmount()
    vi.unstubAllGlobals()
  })

  it('leaves cut and paste to a window over the page', () => {
    const { pageStore } = setup(['B'])
    const requests = stubSource()
    openWindowOverPage()
    expect(fireEvent.keyDown(document, { key: 'x', ctrlKey: true })).toBe(true)
    expect(pasteEvent({ 'text/plain': 'words' }).defaultPrevented).toBe(false)
    expect(requests).toEqual([])
    expect(pageStore.__pasteBlocks).not.toHaveBeenCalled()
  })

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
    mountKeys(pageStore, vi.fn())

    fireEvent.keyDown(document, { key: 'x', ctrlKey: true })

    await waitFor(() => expect(pageStore.getState().blocks).toEqual([]))
    expect(batches).toEqual([['A', 'B']])
    expect(singles).toEqual([])
  })

  it('Ctrl+X held down cuts once', async () => {
    stubSource()
    const { pageStore } = setup(['A'])
    fireEvent.keyDown(document, { key: 'x', ctrlKey: true })
    await waitFor(() => expect(pageStore.__removeMany).toHaveBeenCalledTimes(1))
    useBlockStore.setState({ selectedBlockIds: ['B'] })
    expect(fireEvent.keyDown(document, { key: 'x', ctrlKey: true, repeat: true })).toBe(false)
    await copyInFlight()
    expect(pageStore.__removeMany).toHaveBeenCalledTimes(1)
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
    stubInvoke(mockedInvoke, { read_outside_files: () => [] })
    const { pageStore } = setup(['A'])

    fireEvent.keyDown(document, { key: 'v', ctrlKey: true })

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('error.pasteBlocksFailed')))
    expect(pageStore.__pasteBlocks).not.toHaveBeenCalled()
  })

  it('Ctrl+V with no paste event reads the clipboard, once, and pastes below the last selected block', async () => {
    mockReadText.mockResolvedValue('- pasted\n  - nested')
    const { pageStore } = setup(['A', 'B'])

    fireEvent.keyDown(document, { key: 'v', ctrlKey: true })

    await waitFor(() => expect(pageStore.__pasteBlocks).toHaveBeenCalledTimes(1))
    expect(pageStore.__pasteBlocks.mock.calls[0]?.slice(0, 2)).toEqual([
      'B',
      { kind: 'text', text: '- pasted\n  - nested' },
    ])
  })

  it('a paste event brings the HTML, and the clipboard is not read again (#7964)', async () => {
    const { pageStore } = setup(['A', 'B'])

    fireEvent.keyDown(document, { key: 'v', ctrlKey: true })
    const event = pasteEvent({
      'text/html': '<ul><li>one<ol><li><b>two</b></li></ol></li></ul>',
      'text/plain': 'one\ntwo',
    })

    expect(event.defaultPrevented).toBe(true)
    await waitFor(() => expect(pageStore.__pasteBlocks).toHaveBeenCalledTimes(1))
    expect(pageStore.__pasteBlocks.mock.calls[0]?.slice(0, 2)).toEqual([
      'B',
      { kind: 'text', text: '- one\n  1. **two**\n' },
    ])
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(mockReadText).not.toHaveBeenCalled()
    expect(pageStore.__pasteBlocks).toHaveBeenCalledTimes(1)
  })

  it('leaves a paste into a field to the field', () => {
    setup(['A'])
    const field = document.createElement('input')
    document.body.append(field)
    onTestFinished(() => field.remove())

    expect(pasteEvent({ 'text/plain': 'x' }, field).defaultPrevented).toBe(false)
  })

  it('pastes below the outermost block of a selection that ends in its child (#7964)', async () => {
    const { pageStore } = setup(['A', 'A1'])

    pasteEvent({ 'text/plain': 'x' })

    await waitFor(() => expect(pageStore.__pasteBlocks).toHaveBeenCalledTimes(1))
    expect(pageStore.__pasteBlocks.mock.calls[0]?.[0]).toBe('A')
  })

  it('makes what it pasted the selection, and brings it into view (#7964)', async () => {
    const { pageStore } = setup(['B'])
    pageStore.__pasteBlocks.mockResolvedValue(['N1', 'N2'])
    const rows = document.createElement('div')
    document.body.append(rows)
    onTestFinished(() => rows.remove())
    rows.innerHTML = '<div data-block-id="N1"></div><div data-block-id="N2"></div>'
    const shown: unknown[] = []
    for (const row of rows.children) {
      row.scrollIntoView = () => shown.push(row.getAttribute('data-block-id'))
    }

    pasteEvent({ 'text/plain': '- a\n- b' })

    await waitFor(() => expect(shown).toEqual(['N2', 'N1']))
    expect(useBlockStore.getState().selectedBlockIds).toEqual(['N1', 'N2'])
  })

  it('selects nothing over a block the user went on to edit', async () => {
    const { pageStore } = setup(['B'])
    pageStore.__pasteBlocks.mockImplementation(async () => {
      useBlockStore.setState({ focusedBlockId: 'A', selectedBlockIds: [] })
      return ['N1']
    })

    pasteEvent({ 'text/plain': '- a' })

    await waitFor(() => expect(pageStore.__pasteBlocks).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(useBlockStore.getState()).toMatchObject({ focusedBlockId: 'A', selectedBlockIds: [] })
  })

  it('a cut leaves its roots for the paste of it to move, until something else is copied (#7964)', async () => {
    stubSource()
    const { pageStore } = setup(['A', 'A1', 'B'])
    fireEvent.keyDown(document, { key: 'x', ctrlKey: true })
    await waitFor(() => expect(pageStore.__removeMany).toHaveBeenCalled())

    pasteEvent({ 'text/plain': SOURCE })
    await waitFor(() => expect(pageStore.__pasteBlocks).toHaveBeenCalledTimes(1))
    pasteEvent({ 'text/plain': 'other' })
    await waitFor(() => expect(pageStore.__pasteBlocks).toHaveBeenCalledTimes(2))

    expect(pageStore.__pasteBlocks.mock.calls.map((call) => call[1])).toEqual([
      { kind: 'blocks', text: SOURCE, cut: ['A', 'B'] },
      { kind: 'text', text: 'other' },
    ])
  })

  it('a paste from a menu reads the HTML, and takes the place of an empty block (#7964)', async () => {
    const { pageStore } = setup([])
    const item = {
      types: ['text/html', 'text/plain'],
      getType: async (type: string) => ({
        text: async () => (type === 'text/html' ? '<p>a <i>b</i></p>' : 'a b'),
      }),
    }
    mockClipboardRead.mockResolvedValue([item as unknown as ClipboardItem])

    await pasteFromClipboard('A')
    pageStore.setState({ blocksById: new Map([['A', makeBlock({ id: 'A', content: '' })]]) })
    await pasteFromClipboard('A')

    const input = { kind: 'text', text: 'a *b*\n' }
    expect(pageStore.__pasteBlocks.mock.calls).toEqual([
      ['A', input, undefined, expect.any(Function)],
      ['A', input, { before: '', after: '' }, expect.any(Function)],
    ])
    expect(mockReadText).not.toHaveBeenCalled()
  })

  it('a paste from a menu that can read only text finds the blocks last copied here', async () => {
    const { pageStore } = setup([])
    const documentText = '- one\n  attachments:: [a.png](attachment:ATT1)\n'
    const copy = copiedForms(documentText)
    rememberCopy(copy)
    mockReadText.mockResolvedValue(documentText)
    await pasteFromClipboard('A')
    // *Copy as plain text* of the same has no HTML, and stays text.
    rememberCopy({ documentText, html: '', text: documentText })
    await pasteFromClipboard('A')

    expect(pageStore.__pasteBlocks.mock.calls.map((call) => call[1])).toEqual([
      { kind: 'blocks', text: documentText, cut: [] },
      { kind: 'text', text: documentText },
    ])
  })

  it('offers to undo what it pasted, while nothing was written since', async () => {
    const { pageStore } = setup(['A'])
    pageStore.setState({ rootParentId: 'PAGE_1' })
    const refs = [{ device_id: 'D', seq: 7 }]
    pageStore.__pasteBlocks.mockImplementation(async (_anchor, _input, _splice, onPasted) => {
      useUndoStore.getState().onNewAction('PAGE_1', refs)
      onPasted(null)
      return ['N1']
    })

    pasteEvent({ 'text/plain': 'x' })

    await waitFor(() =>
      expect(vi.mocked(toast)).toHaveBeenCalledWith(
        t('block.pastedBlocks', { count: 1 }),
        expect.objectContaining({ action: expect.objectContaining({ label: t('action.undo') }) }),
      ),
    )
    const undo = vi.mocked(toast).mock.lastCall?.[1]?.action as unknown as {
      onClick: () => void
    }
    undo.onClick()
    expect(performPageUndo).toHaveBeenCalledExactlyOnceWith('PAGE_1')
    useUndoStore.getState().onNewAction('PAGE_1', [{ device_id: 'D', seq: 8 }])
    undo.onClick()
    expect(vi.mocked(toast)).toHaveBeenLastCalledWith(t('block.pasteUndoStale'))
    expect(performPageUndo).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['page', null, 'B'],
    ['block zoomed into', 'A', 'A1'],
  ])(
    'with nothing selected, pastes below the last block of the one %s',
    async (_, rootId, last) => {
      const { pageStore } = setup([], rootId)

      expect(pasteEvent({ 'text/plain': 'x' }).defaultPrevented).toBe(true)

      await waitFor(() => expect(pageStore.__pasteBlocks.mock.calls[0]?.[0]).toBe(last))
    },
  )

  it('with nothing selected and a menu open, pastes nowhere', () => {
    setup([])
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    document.body.append(menu)

    expect(pasteEvent({ 'text/plain': 'x' }, menu).defaultPrevented).toBe(false)
    menu.remove()
  })

  it('with nothing selected and two days shown, pastes nowhere', () => {
    setup([])
    setup([])

    expect(pasteEvent({ 'text/plain': 'x' }).defaultPrevented).toBe(false)
  })

  describe('pictures', () => {
    const PICTURE: OutsideFile = { name: 'image.png', size_bytes: 1, bytes: btoa('x') }

    /** The blocks files were attached to, each with a file's name. */
    function stubAttach(outside: () => OutsideFile[] | Promise<OutsideFile[]> = () => []) {
      const attached: unknown[] = []
      stubInvoke(mockedInvoke, {
        read_outside_files: outside,
        add_attachment_with_bytes: (args) => {
          const { blockId, filename } = args as { blockId: string; filename: string }
          attached.push([blockId, filename])
          return {
            id: `ATT_${filename}`,
            block_id: blockId,
            filename,
            mime_type: 'image/png',
            size_bytes: 1,
            fs_path: '',
            created_at: 0,
            op_refs: [],
          }
        },
      })
      return attached
    }

    it('a page holds in itself go to the last block pasted', async () => {
      const { pageStore } = setup(['A'])
      pageStore.setState({ rootParentId: 'PAGE_1' })
      const attached = stubAttach()
      pageStore.__pasteBlocks.mockImplementation(async (_anchor, _input, _splice, onPasted) => {
        useUndoStore.getState().onNewAction('PAGE_1', [{ device_id: 'D', seq: 7 }])
        onPasted(null)
        return ['N1', 'N2']
      })
      const picture = `<img alt="x" src="data:image/png;base64,${'AAAA'.repeat(60)}">`

      pasteEvent({ 'text/html': `<p>one ${picture}</p><p>two</p>`, 'text/plain': 'one two' })

      await waitFor(() => expect(attached).toEqual([['N2', 'image.png']]))
      expect(pageStore.__pasteBlocks.mock.calls[0]?.[1]).toEqual({
        kind: 'text',
        text: 'one\n\ntwo\n',
      })
      // The attachment is the newest step, which its Undo would take back instead.
      await waitFor(() => expect(useBlockStore.getState().selectedBlockIds).toEqual(['N1', 'N2']))
      expect(vi.mocked(toast)).not.toHaveBeenCalled()
    })

    it.each([
      [
        'a file, with what describes it',
        {
          'text/html': `<img alt="logo" src="data:image/png;base64,${'AAAA'.repeat(60)}">`,
          'text/plain': 'logo',
        },
        [new File(['x'], 'image.png', { type: 'image/png' })],
      ],
      [
        'one in HTML, with what describes it',
        {
          'text/html': `<img alt="logo" src="data:image/png;base64,${'AAAA'.repeat(60)}">`,
          'text/plain': 'logo',
        },
        [],
      ],
    ])('alone get a block of their own: %s', async (_, data, files) => {
      const { pageStore } = setup([])
      const attached = stubAttach()
      const createBelow = vi.fn().mockResolvedValue('NEW')
      pageStore.setState({ createBelow })

      expect(pasteEvent(data, document.body, files).defaultPrevented).toBe(true)

      await waitFor(() => expect(attached).toEqual([['NEW', 'image.png']]))
      expect(createBelow).toHaveBeenCalledExactlyOnceWith('B')
      await waitFor(() => expect(useBlockStore.getState().selectedBlockIds).toEqual(['NEW']))
    })

    it('the menu reads from the clipboard are attached', async () => {
      setup(['A'])
      const attached = stubAttach()
      mountedStores[0]?.setState({ createBelow: vi.fn().mockResolvedValue('NEW') })
      mockClipboardRead.mockResolvedValue([
        new ClipboardItem({
          'image/png': new Blob(['x'], { type: 'image/png' }),
          'text/html': new Blob(['<img alt="logo" src="https://a.b/c.png">'], {
            type: 'text/html',
          }),
        }),
      ])

      await pasteFromClipboard('A')

      expect(attached).toEqual([['NEW', 'image.png']])
    })

    it('WebKitGTK keeps from the menu are attached', async () => {
      setup(['A'])
      const attached = stubAttach(() => [PICTURE])
      mountedStores[0]?.setState({ createBelow: vi.fn().mockResolvedValue('NEW') })
      mockReadText.mockRejectedValue(new Error('incorrect type received from clipboard'))

      await pasteFromClipboard('A')

      expect(attached).toEqual([['NEW', 'image.png']])
      expect(toast.error).not.toHaveBeenCalled()
    })

    it('WebKitGTK keeps from Ctrl+V are attached once, however long they take to read', async () => {
      setup(['A'])
      let answer = (_: OutsideFile[]): void => undefined
      const reads = vi.fn(() => new Promise<OutsideFile[]>((resolve) => (answer = resolve)))
      const attached = stubAttach(reads)
      onTestFinished(installGtkClipboard())
      const createBelow = vi.fn().mockResolvedValue('NEW')
      mountedStores[0]?.setState({ createBelow })

      fireEvent.keyDown(document.body, { key: 'v', ctrlKey: true })
      pasteEvent({})
      // Past the time a paste event may take.
      await new Promise((resolve) => setTimeout(resolve, 150))
      expect(mockReadText).not.toHaveBeenCalled()
      answer([PICTURE])

      await waitFor(() => expect(attached).toEqual([['NEW', 'image.png']]))
      expect(reads).toHaveBeenCalledOnce()
      expect(createBelow).toHaveBeenCalledOnce()
    })

    it('are none on an empty clipboard, of which nothing is said', async () => {
      setup(['A'])
      stubAttach()
      const createBelow = vi.fn()
      mountedStores[0]?.setState({ createBelow })

      await pasteFromClipboard('A')

      expect(createBelow).not.toHaveBeenCalled()
      expect(toast.error).not.toHaveBeenCalled()
    })
  })

  it.each([
    ['refuses the read, as with a picture on it, says that it failed', true],
    ['reads as empty says nothing', false],
  ])('a menu paste from a clipboard the web view of macOS or Windows %s', async (_, refused) => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
    )
    onTestFinished(() => void vi.restoreAllMocks())
    setup(['A'])
    if (refused) mockClipboardRead.mockRejectedValue(new Error('NotAllowedError'))
    else mockClipboardRead.mockResolvedValue([])
    mockReadText.mockResolvedValue('')

    await pasteFromClipboard('A')

    expect(vi.mocked(toast.error).mock.calls.map(([text]) => text)).toEqual(
      refused ? [t('error.pasteBlocksFailed')] : [],
    )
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
      mountKeys(day1, clear1)
      mountKeys(day2, clear2)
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
        expect(day2.__pasteBlocks).toHaveBeenCalledWith(
          'D2',
          { kind: 'text', text: '- pasted' },
          undefined,
          expect.any(Function),
        ),
      )
      expect(day2.__pasteBlocks).toHaveBeenCalledTimes(1)
      expect(day1.__pasteBlocks).not.toHaveBeenCalled()
      expect(mockReadText).toHaveBeenCalledTimes(1)
    })
  })
})
