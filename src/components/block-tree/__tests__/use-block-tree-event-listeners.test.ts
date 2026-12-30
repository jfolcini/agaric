/**
 * Tests for useBlockTreeEventListeners hook.
 *
 * The hook no longer installs document listeners; it registers this
 * tree's handlers with the focus-keyed block command bus. A producer's
 * `dispatchBlockCommand` routes through the bus to the single tree whose page
 * store owns the GLOBAL `focusedBlockId` (`useBlockStore`). These tests set
 * that global focus and assert each command reaches the correct callback, fires
 * exactly once (in the owning tree only), and is torn down on unmount.
 */

import type { InvokeArgs } from '@tauri-apps/api/core'
import { invoke } from '@tauri-apps/api/core'
import { render, renderHook } from '@testing-library/react'
import type { TFunction } from 'i18next'
import { createElement, Fragment, useEffect } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { makeBlock, makeBlockRow, withOps } from '@/__tests__/fixtures'
import { stubInvoke, type TypedInvokeHandlers } from '@/__tests__/helpers/invoke'
import { useBlockProperties } from '@/components/block-tree/use-block-properties'
import type { UseBlockTreeEventListenersOptions } from '@/components/block-tree/use-block-tree-event-listeners'
import { useBlockTreeEventListeners } from '@/components/block-tree/use-block-tree-event-listeners'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import type { PasteInput, PropertyRow } from '@/lib/bindings'
import { listStyleFromRows, setListStyle } from '@/lib/list-style'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import {
  __resetBlockCommandBus,
  dispatchBlockCommand,
  mountedTreeStores,
} from '@/stores/block-command-bus'
import { useBlockStore } from '@/stores/blocks'
import { createPageBlockStore, PageBlockContext } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

// #4552 slice 2 — `setListStyle` is a real IPC-backed write; stub it so the
// TURN_INTO_BLOCK tests exercise the dispatch wiring only (the IPC path itself
// is covered by `list-style.test.ts`).
vi.mock('@/lib/list-style', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/list-style')>()
  return { ...actual, setListStyle: vi.fn().mockResolvedValue([]) }
})

/** A page store that owns the given blocks: the bus routes on `storeOwnsBlock`. */
function makePageStore(
  ownedBlocks: Array<{ id: string; content?: string }>,
): UseBlockTreeEventListenersOptions['pageStore'] {
  const pageStore = createPageBlockStore('PAGE_1')
  pageStore.setState({
    blocks: ownedBlocks.map((b) => makeBlock({ content: '', ...b })),
    loading: false,
  })
  return pageStore
}

function makeOptions(
  overrides: Partial<UseBlockTreeEventListenersOptions> = {},
): UseBlockTreeEventListenersOptions {
  return {
    focusedBlockId: 'BLOCK_1',
    rootParentId: 'PAGE_1',
    handleToggleTodo: vi.fn(),
    handleTogglePriority: vi.fn(),
    handleShowProperties: vi.fn(),
    handleOpenQueryBuilder: vi.fn(),
    handleOpenEmojiPicker: vi.fn(),
    rovingEditor: {
      editor: null,
      mount: vi.fn(),
      unmount: vi.fn(),
    } as unknown as RovingEditorHandle,
    datePickerCursorPos: { current: undefined },
    setDatePickerMode: vi.fn(),
    setDatePickerOpen: vi.fn(),
    pageStore: makePageStore([{ id: 'BLOCK_1' }]),
    t: ((key: string) => key) as unknown as TFunction,
    ...overrides,
  }
}

/** Set the GLOBAL focused block id the bus routes on. */
function setGlobalFocus(id: string | null): void {
  useBlockStore.setState({ focusedBlockId: id })
}

const mockedInvoke = vi.mocked(invoke)

/**
 * The commands the dispatched events can reach, each answering what its
 * binding declares; anything else fails by name.
 *
 * `edit_block` resolves a `WithOps` envelope whose `op_refs` the
 * `applyContentEdit` undo-ref capture reads. `get_property` is here because
 * cycling a task to DONE fires the `blocked_by` dependency warning.
 */
function stubListenerInvoke(overrides: TypedInvokeHandlers = {}): void {
  stubInvoke(mockedInvoke, {
    edit_block: (args) => ({
      op_refs: [{ device_id: 'dev1', seq: 3 }],
      ...makeBlockRow({ id: args['blockId'] as string, content: args['toText'] as string }),
    }),
    set_priority: (args) =>
      makeBlockRow({ id: args['blockId'] as string, priority: args['level'] as string | null }),
    set_todo_state: (args) =>
      withOps(
        makeBlockRow({ id: args['blockId'] as string, todo_state: args['state'] as string | null }),
      ),
    get_property: () => null,
    create_block: (args) =>
      withOps(makeBlockRow({ id: args['blockId'] as string, content: args['content'] as string })),
    ...overrides,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  stubListenerInvoke()
  __resetBlockCommandBus()
  setGlobalFocus('BLOCK_1')
  useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
})

afterEach(() => {
  __resetBlockCommandBus()
  setGlobalFocus(null)
})

describe('useBlockTreeEventListeners', () => {
  describe('OPEN_QUERY_BUILDER', () => {
    it('opens the builder and leaves the block, what was typed in it saved', () => {
      const pageStore = createPageBlockStore('PAGE_1')
      pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', content: '' })], loading: false })
      const opts = makeOptions({
        pageStore,
        rovingEditor: {
          editor: null,
          activeBlockId: 'BLOCK_1',
          originalMarkdown: '',
          storedMarkdown: '',
          mount: vi.fn(),
          unmount: vi.fn(() => 'my notes'),
        } as unknown as RovingEditorHandle,
      })
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('OPEN_QUERY_BUILDER')

      expect(opts.handleOpenQueryBuilder).toHaveBeenCalledOnce()
      expect(useBlockStore.getState().focusedBlockId).toBeNull()
      expect(pageStore.getState().blocksById.get('BLOCK_1')?.content).toBe('my notes')
    })
  })

  describe('CYCLE_PRIORITY', () => {
    it('calls handleTogglePriority when event is dispatched', () => {
      const opts = makeOptions()
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('CYCLE_PRIORITY')

      expect(opts.handleTogglePriority).toHaveBeenCalledWith('BLOCK_1')
    })

    it('does not call handleTogglePriority when no block is focused', () => {
      setGlobalFocus(null)
      const opts = makeOptions({ focusedBlockId: null })
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('CYCLE_PRIORITY')

      expect(opts.handleTogglePriority).not.toHaveBeenCalled()
    })
  })

  describe('SET_PRIORITY_1/2/3', () => {
    it('calls setPriority for SET_PRIORITY_1 event', async () => {
      const opts = makeOptions()
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('SET_PRIORITY_1')

      // The handler is async — wait for it
      await vi.waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('set_priority', {
          blockId: 'BLOCK_1',
          level: '1',
        })
      })
    })

    it('does not call setPriority when no block is focused', async () => {
      setGlobalFocus(null)
      const opts = makeOptions({ focusedBlockId: null })
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('SET_PRIORITY_1')

      // The bus is a no-op when nothing is focused, so the async handler never
      // runs. Flush one microtask for defensive determinism, then assert
      // absence of the side effect.
      await Promise.resolve()

      const callsForSetPriority = mockedInvoke.mock.calls.filter(
        (c: unknown[]) => c[0] === 'set_priority',
      )
      expect(callsForSetPriority).toHaveLength(0)
    })
  })

  describe('OPEN_DATE_PICKER', () => {
    it('opens date picker with "date" mode when event is dispatched', () => {
      const opts = makeOptions()
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('OPEN_DATE_PICKER')

      expect(opts.setDatePickerMode).toHaveBeenCalledWith('date')
      expect(opts.setDatePickerOpen).toHaveBeenCalledWith(true)
    })

    it('does not open when no block is focused', () => {
      setGlobalFocus(null)
      const opts = makeOptions({ focusedBlockId: null })
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('OPEN_DATE_PICKER')

      expect(opts.setDatePickerOpen).not.toHaveBeenCalled()
    })

    it('does not install document listeners (no per-tree fan-out)', () => {
      const addSpy = vi.spyOn(document, 'addEventListener')

      const opts = makeOptions()
      const { unmount } = renderHook(() => useBlockTreeEventListeners(opts))

      // The hook registers with the command bus, not `document`; no
      // block-event keydown/custom listeners are attached at the document level.
      const blockEventListenerAdds = addSpy.mock.calls.filter(([name]) =>
        typeof name === 'string' ? name.includes('-') || name === 'keydown' : false,
      )
      expect(blockEventListenerAdds).toHaveLength(0)

      unmount()
      addSpy.mockRestore()
    })
  })

  describe('OPEN_DUE_DATE_PICKER', () => {
    it('opens date picker with "due" mode', () => {
      const opts = makeOptions()
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('OPEN_DUE_DATE_PICKER')

      expect(opts.setDatePickerMode).toHaveBeenCalledWith('due')
      expect(opts.setDatePickerOpen).toHaveBeenCalledWith(true)
    })
  })

  describe('OPEN_SCHEDULED_DATE_PICKER', () => {
    it('opens date picker with "schedule" mode', () => {
      const opts = makeOptions()
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('OPEN_SCHEDULED_DATE_PICKER')

      expect(opts.setDatePickerMode).toHaveBeenCalledWith('schedule')
      expect(opts.setDatePickerOpen).toHaveBeenCalledWith(true)
    })
  })

  describe('TOGGLE_TODO_STATE', () => {
    it('calls handleToggleTodo when event is dispatched', () => {
      const opts = makeOptions()
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('TOGGLE_TODO_STATE')

      expect(opts.handleToggleTodo).toHaveBeenCalledWith('BLOCK_1')
    })

    it('does not call handleToggleTodo when no block is focused', () => {
      setGlobalFocus(null)
      const opts = makeOptions({ focusedBlockId: null })
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('TOGGLE_TODO_STATE')

      expect(opts.handleToggleTodo).not.toHaveBeenCalled()
    })
  })

  describe('OPEN_BLOCK_PROPERTIES', () => {
    it('calls handleShowProperties when event is dispatched', () => {
      const opts = makeOptions()
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('OPEN_BLOCK_PROPERTIES')

      expect(opts.handleShowProperties).toHaveBeenCalledWith('BLOCK_1')
    })

    it('does not call handleShowProperties when no block is focused', () => {
      setGlobalFocus(null)
      const opts = makeOptions({ focusedBlockId: null })
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('OPEN_BLOCK_PROPERTIES')

      expect(opts.handleShowProperties).not.toHaveBeenCalled()
    })
  })

  describe('Cleanup', () => {
    it('unregisters all command handlers on unmount', () => {
      const opts = makeOptions()
      const { unmount } = renderHook(() => useBlockTreeEventListeners(opts))

      unmount()

      // After unmount, commands should not trigger callbacks
      dispatchBlockCommand('CYCLE_PRIORITY')
      dispatchBlockCommand('TOGGLE_TODO_STATE')
      dispatchBlockCommand('OPEN_BLOCK_PROPERTIES')

      expect(opts.handleTogglePriority).not.toHaveBeenCalled()
      expect(opts.handleToggleTodo).not.toHaveBeenCalled()
      expect(opts.handleShowProperties).not.toHaveBeenCalled()
    })

    it('is registered for a passive effect earlier in the tree, at mount and across a re-render', () => {
      const pageStore = makePageStore([{ id: 'BLOCK_1' }])
      const seen: boolean[] = []
      // Ahead of the tree, as the App header's find bar is.
      function Reader({ tick }: { tick: number }) {
        useEffect(() => {
          seen.push(mountedTreeStores().includes(pageStore))
        }, [tick])
        return null
      }
      // Fresh handlers each render re-run the registration, as BlockTree's renders do.
      function Tree() {
        useBlockTreeEventListeners(makeOptions({ pageStore }))
        return null
      }
      const view = (tick: number) =>
        createElement(Fragment, null, createElement(Reader, { tick }), createElement(Tree))

      const { rerender } = render(view(0))
      rerender(view(1))

      expect(seen).toEqual([true, true])
    })
  })

  // These toolbar buttons previously dispatched events with no consumer.
  describe('structural toolbar inserts (#253)', () => {
    function structuralOpts(content: string) {
      const mount = vi.fn()
      const opts = makeOptions({
        rovingEditor: { editor: null, mount, unmount: vi.fn() } as unknown as RovingEditorHandle,
        pageStore: makePageStore([{ id: 'BLOCK_1', content }]),
      })
      return { opts, mount }
    }

    it('INSERT_DIVIDER puts a divider and an empty block below the focused block', async () => {
      const { opts } = structuralOpts('hello')
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('INSERT_DIVIDER')

      await vi.waitFor(() =>
        expect(opts.pageStore.getState().blocks.map((b) => b.content)).toEqual([
          'hello',
          '---',
          '',
        ]),
      )
    })

    it('INSERT_CALLOUT edits the focused block to a callout', async () => {
      const toText = '> [!INFO] hello'
      const { opts, mount } = structuralOpts('hello')
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('INSERT_CALLOUT')

      await vi.waitFor(() =>
        expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
          blockId: 'BLOCK_1',
          toText,
          baseText: 'hello',
        }),
      )
      // The block is re-mounted with the new content (matches the slash path).
      await vi.waitFor(() =>
        expect(mount).toHaveBeenCalledWith('BLOCK_1', toText, { cursorPlacement: undefined }),
      )
    })

    // TURN_INTO_BLOCK also writes the `listStyle` property the
    // target type implies, alongside the existing content edit.
    it('TURN_INTO_BLOCK { type: numbered-list } edits content bare AND sets listStyle=ordered', async () => {
      const { opts } = structuralOpts('hello')
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('TURN_INTO_BLOCK', { type: 'numbered-list' })

      await vi.waitFor(() =>
        expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
          blockId: 'BLOCK_1',
          toText: 'hello',
          baseText: 'hello',
        }),
      )
      await vi.waitFor(() =>
        expect(vi.mocked(setListStyle)).toHaveBeenCalledWith('BLOCK_1', 'ordered'),
      )
    })

    it.each([
      ['warning', '> [!WARNING] hello'],
      ['tip', '> [!TIP] hello'],
      ['bogus', '> [!INFO] hello'], // unknown type falls back to info (#215)
    ] as const)('INSERT_CALLOUT { type: %s } → "%s"', async (type, toText) => {
      const { opts } = structuralOpts('hello')
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('INSERT_CALLOUT', { type })

      await vi.waitFor(() =>
        expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
          blockId: 'BLOCK_1',
          toText,
          baseText: 'hello',
        }),
      )
    })

    // A callout is not a list: like every Turn into target but the two lists, it
    // drops a bulleted block's `listStyle`, read back here from the mock backend.
    it('INSERT_CALLOUT clears the block’s list style', async () => {
      seedBlocks()
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
      const actual = await vi.importActual<typeof import('@/lib/list-style')>('@/lib/list-style')
      vi.mocked(setListStyle).mockImplementationOnce(actual.setListStyle)
      const blockId = SEED_IDS.BLOCK_GS_1
      await actual.setListStyle(blockId, 'bullet')
      const styleOf = () =>
        listStyleFromRows(dispatch('get_properties', { blockId }) as PropertyRow[])
      expect(styleOf()).toBe('bullet')
      setGlobalFocus(blockId)
      const opts = makeOptions({
        focusedBlockId: blockId,
        pageStore: makePageStore([{ id: blockId, content: 'hello' }]),
      })
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('INSERT_CALLOUT', { type: 'warning' })

      await vi.waitFor(() => expect(styleOf()).toBe('none'))
      expect(toast.error).not.toHaveBeenCalled()
    })

    // A refused `edit_block` leaves the block as it was: still a list, and told once.
    it.each([
      ['INSERT_CALLOUT', undefined, 'slash.calloutFailed'],
      ['TURN_INTO_BLOCK', { type: 'paragraph' }, 'slash.turnIntoFailed'],
    ] as const)('%s keeps the list style when the edit is refused', async (event, detail, key) => {
      seedBlocks()
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
        if (cmd === 'edit_block') throw new Error('refused')
        return dispatch(cmd, args)
      })
      const actual = await vi.importActual<typeof import('@/lib/list-style')>('@/lib/list-style')
      vi.mocked(setListStyle).mockImplementation(actual.setListStyle)
      onTestFinished(() => {
        vi.mocked(setListStyle).mockReset().mockResolvedValue([])
      })
      const blockId = SEED_IDS.BLOCK_GS_1
      await actual.setListStyle(blockId, 'bullet')
      const styleOf = () =>
        listStyleFromRows(dispatch('get_properties', { blockId }) as PropertyRow[])
      setGlobalFocus(blockId)
      const opts = makeOptions({
        focusedBlockId: blockId,
        pageStore: makePageStore([{ id: blockId, content: 'hello' }]),
      })
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand(event, detail)

      await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith(key))
      // The handler is not awaitable: a macrotask lets whatever it still has queued run first.
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(styleOf()).toBe('bullet')
      expect(toast.error).toHaveBeenCalledTimes(1)
    })

    it('INSERT_CALLOUT toasts once when clearing the list style fails', async () => {
      vi.mocked(setListStyle).mockRejectedValueOnce(new Error('boom'))
      const { opts } = structuralOpts('hello')
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('INSERT_CALLOUT')

      await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('slash.calloutFailed'))
      expect(toast.error).toHaveBeenCalledTimes(1)
      expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
        blockId: 'BLOCK_1',
        toText: '> [!INFO] hello',
        baseText: 'hello',
      })
    })

    it('no-ops when no block is focused', () => {
      setGlobalFocus(null)
      const { opts } = structuralOpts('hello')
      renderHook(() => useBlockTreeEventListeners({ ...opts, focusedBlockId: null }))

      dispatchBlockCommand('INSERT_DIVIDER')

      expect(mockedInvoke).not.toHaveBeenCalledWith('edit_block', expect.anything())
    })

    it('removes the structural handlers on unmount', () => {
      const { opts } = structuralOpts('hello')
      const { unmount } = renderHook(() => useBlockTreeEventListeners(opts))
      unmount()
      mockedInvoke.mockClear()

      dispatchBlockCommand('INSERT_DIVIDER')

      expect(mockedInvoke).not.toHaveBeenCalledWith('edit_block', expect.anything())
    })
  })

  // The editor's paste handler converts clipboard HTML ASYNCHRONOUSLY,
  // then routes multi-block content through the bus. It captures the focused
  // block id at paste time as `detail.targetBlockId`; the receiver must reject
  // the paste when focus has since moved, rather than dumping the content into
  // whatever block is focused at resolution time.
  describe('PASTE_BLOCKS captured-target guard (#2033)', () => {
    const INPUT: PasteInput = { kind: 'text', text: 'a' }

    function pasteOpts() {
      const pasteBlocks = vi.fn().mockResolvedValue([])
      const blocksById = new Map([['BLOCK_1', { id: 'BLOCK_1', content: '' }]])
      const opts = makeOptions({
        pageStore: {
          setState: vi.fn(),
          getState: () => ({ blocksById, blocks: [{ id: 'BLOCK_1', content: '' }], pasteBlocks }),
          getInitialState: vi.fn(),
          subscribe: vi.fn(),
        } as unknown as UseBlockTreeEventListenersOptions['pageStore'],
      })
      return { opts, pasteBlocks }
    }

    it('pastes when the captured target matches the focused block, with the splice', async () => {
      const { opts, pasteBlocks } = pasteOpts()
      renderHook(() => useBlockTreeEventListeners(opts))
      const splice = { before: 'a', after: 'b' }

      dispatchBlockCommand('PASTE_BLOCKS', { input: INPUT, targetBlockId: 'BLOCK_1', splice })

      await vi.waitFor(() =>
        expect(pasteBlocks).toHaveBeenCalledWith('BLOCK_1', INPUT, splice, expect.any(Function)),
      )
    })

    it('no-ops (does NOT paste into the wrong block) when focus moved since paste', async () => {
      const { opts, pasteBlocks } = pasteOpts()
      renderHook(() => useBlockTreeEventListeners(opts))

      // Paste was claimed while OTHER_BLOCK was focused, but focus is now BLOCK_1.
      dispatchBlockCommand('PASTE_BLOCKS', { input: INPUT, targetBlockId: 'OTHER_BLOCK' })
      await Promise.resolve()

      expect(pasteBlocks).not.toHaveBeenCalled()
    })

    it('pastes when no target was captured (null targetBlockId — legacy payload)', async () => {
      const { opts, pasteBlocks } = pasteOpts()
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('PASTE_BLOCKS', { input: INPUT, targetBlockId: null })

      await vi.waitFor(() =>
        expect(pasteBlocks).toHaveBeenCalledWith('BLOCK_1', INPUT, undefined, expect.any(Function)),
      )
    })
  })

  // Journal week/month mount one BlockTree (one registration here) per
  // day, all sharing the global focusedBlockId. Only the tree whose page store
  // owns the focused block may act; a non-owning tree must perform ZERO side
  // effects. The focus-keyed bus enforces this by construction.
  describe('#713 — multi-tree ownership gating', () => {
    /** Two trees with distinct page stores; the global focus is in tree A. */
    function renderTwoTrees() {
      setGlobalFocus('BLOCK_A')
      const treeA = makeOptions({
        focusedBlockId: 'BLOCK_A',
        pageStore: makePageStore([{ id: 'BLOCK_A', content: 'hello' }]),
      })
      const treeB = makeOptions({
        focusedBlockId: 'BLOCK_A', // global focus — foreign to tree B's store
        pageStore: makePageStore([{ id: 'BLOCK_B', content: 'other' }]),
      })
      renderHook(() => useBlockTreeEventListeners(treeA))
      renderHook(() => useBlockTreeEventListeners(treeB))
      return { treeA, treeB }
    }

    it('TOGGLE_TODO_STATE fires exactly once, in the owning tree only', () => {
      const { treeA, treeB } = renderTwoTrees()

      dispatchBlockCommand('TOGGLE_TODO_STATE')

      expect(treeA.handleToggleTodo).toHaveBeenCalledTimes(1)
      expect(treeA.handleToggleTodo).toHaveBeenCalledWith('BLOCK_A')
      expect(treeB.handleToggleTodo).not.toHaveBeenCalled()
    })

    it('CYCLE_PRIORITY fires exactly once, in the owning tree only', () => {
      const { treeA, treeB } = renderTwoTrees()

      dispatchBlockCommand('CYCLE_PRIORITY')

      expect(treeA.handleTogglePriority).toHaveBeenCalledTimes(1)
      expect(treeA.handleTogglePriority).toHaveBeenCalledWith('BLOCK_A')
      expect(treeB.handleTogglePriority).not.toHaveBeenCalled()
    })

    it('SET_PRIORITY_1 issues exactly ONE set_priority IPC and only updates the owning store', async () => {
      const { treeA, treeB } = renderTwoTrees()
      const untouched = treeB.pageStore.getState().blocks

      dispatchBlockCommand('SET_PRIORITY_1')

      await vi.waitFor(() => {
        const calls = mockedInvoke.mock.calls.filter((c: unknown[]) => c[0] === 'set_priority')
        expect(calls).toHaveLength(1)
        expect(calls[0]?.[1]).toEqual({ blockId: 'BLOCK_A', level: '1' })
      })
      expect(treeA.pageStore.getState().blocksById.get('BLOCK_A')?.priority).toBe('1')
      expect(treeB.pageStore.getState().blocks).toBe(untouched)
    })

    it('OPEN_DATE_PICKER opens exactly one picker, in the owning tree only', () => {
      const { treeA, treeB } = renderTwoTrees()

      dispatchBlockCommand('OPEN_DATE_PICKER')

      expect(treeA.setDatePickerOpen).toHaveBeenCalledTimes(1)
      expect(treeA.setDatePickerOpen).toHaveBeenCalledWith(true)
      expect(treeB.setDatePickerOpen).not.toHaveBeenCalled()
    })

    it('INSERT_DIVIDER puts one divider in, via the owning tree only', async () => {
      const { treeA, treeB } = renderTwoTrees()
      const untouched = treeB.pageStore.getState().blocks

      dispatchBlockCommand('INSERT_DIVIDER')

      await vi.waitFor(() =>
        expect(treeA.pageStore.getState().blocks.map((b) => b.content)).toEqual([
          'hello',
          '---',
          '',
        ]),
      )
      expect(treeB.pageStore.getState().blocks).toBe(untouched)
    })

    it('a non-owning tree alone performs zero side effects', async () => {
      // The global focus points at a block that does NOT live in this store.
      setGlobalFocus('BLOCK_A')
      const opts = makeOptions({
        focusedBlockId: 'BLOCK_A',
        pageStore: makePageStore([{ id: 'BLOCK_B' }]),
      })
      const untouched = opts.pageStore.getState().blocks
      renderHook(() => useBlockTreeEventListeners(opts))

      dispatchBlockCommand('CYCLE_PRIORITY')
      dispatchBlockCommand('SET_PRIORITY_1')
      dispatchBlockCommand('OPEN_DATE_PICKER')
      dispatchBlockCommand('OPEN_DUE_DATE_PICKER')
      dispatchBlockCommand('OPEN_SCHEDULED_DATE_PICKER')
      dispatchBlockCommand('TOGGLE_TODO_STATE')
      dispatchBlockCommand('OPEN_BLOCK_PROPERTIES')
      dispatchBlockCommand('INSERT_DIVIDER')

      // Flush any async microtasks.
      await Promise.resolve()

      expect(opts.handleTogglePriority).not.toHaveBeenCalled()
      expect(opts.handleToggleTodo).not.toHaveBeenCalled()
      expect(opts.handleShowProperties).not.toHaveBeenCalled()
      expect(opts.setDatePickerOpen).not.toHaveBeenCalled()
      expect(opts.pageStore.getState().blocks).toBe(untouched)
      expect(mockedInvoke).not.toHaveBeenCalledWith('set_priority', expect.anything())
      expect(mockedInvoke).not.toHaveBeenCalledWith('edit_block', expect.anything())
    })

    it('todo toggle computes the next state from the OWNING store, not a foreign tree', async () => {
      // Real per-page stores + the real `useBlockProperties` cycle logic.
      // Tree A owns BLOCK_A in state DOING → next is DONE. Tree B's store
      // doesn't contain BLOCK_A; pre-#713 its handler computed
      // `current = null` → 'TODO' and raced a conflicting IPC.
      setGlobalFocus('BLOCK_A')
      const storeA = createPageBlockStore('PAGE_A')
      storeA.setState({ blocks: [makeBlock({ id: 'BLOCK_A', todo_state: 'DOING' })] })
      const storeB = createPageBlockStore('PAGE_B')
      storeB.setState({ blocks: [makeBlock({ id: 'BLOCK_B' })] })

      const renderTree = (store: typeof storeA) =>
        renderHook(
          () => {
            const { handleToggleTodo, handleTogglePriority } = useBlockProperties()
            useBlockTreeEventListeners(
              makeOptions({
                focusedBlockId: 'BLOCK_A',
                pageStore: store,
                handleToggleTodo,
                handleTogglePriority,
              }),
            )
          },
          {
            wrapper: ({ children }) =>
              createElement(PageBlockContext.Provider, { value: store }, children),
          },
        )

      renderTree(storeA)
      renderTree(storeB)

      dispatchBlockCommand('TOGGLE_TODO_STATE')

      await vi.waitFor(() => {
        const calls = mockedInvoke.mock.calls.filter((c: unknown[]) => c[0] === 'set_todo_state')
        expect(calls).toHaveLength(1)
        // DOING → DONE per the owning store; a foreign tree would send 'TODO'.
        expect(calls[0]?.[1]).toEqual({ blockId: 'BLOCK_A', state: 'DONE', skipOccurrence: false })
      })
      expect(storeA.getState().blocksById.get('BLOCK_A')?.todo_state).toBe('DONE')
      expect(storeB.getState().blocksById.has('BLOCK_A')).toBe(false)
    })
  })
})
