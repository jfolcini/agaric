import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent } from '@testing-library/react'
import { createElement } from 'react'
import type { Root } from 'react-dom/client'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { deferred, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import {
  performPageRedo,
  performPageUndo,
  runBlockPageHistory,
  useUndoShortcuts,
} from '@/hooks/useUndoShortcuts'

// -- Hoisted mocks (vi.mock factories are hoisted above module scope) ---------

const {
  toastMock,
  mockUndo,
  mockRedo,
  mockLoad,
  mockRenamePage,
  mockNavigateToPage,
  mockGetBlock,
  mockGetPageStore,
  mockPageBlockRegistry,
  mockUndoPages,
} = vi.hoisted(() => {
  const mock = Object.assign(vi.fn(), { error: vi.fn(), dismiss: vi.fn() })

  const undoFn = vi.fn().mockResolvedValue(null)
  const redoFn = vi.fn().mockResolvedValue(null)
  const loadFn = vi.fn().mockResolvedValue(undefined)
  const renamePageFn = vi.fn()
  const getBlockFn = vi.fn().mockResolvedValue(null)

  const mockPageBlockStoreState = {
    load: loadFn,
    blocksById: new Map(),
    rootParentId: 'PAGE_1',
  }
  // Production code now resolves stores via `getPageStore(pageId)`
  // (single source of truth) instead of reading the registry Map directly.
  const registry = new Map<string, { getState: () => unknown }>()
  registry.set('PAGE_1', { getState: () => mockPageBlockStoreState })
  registry.set('PAGE_3', {
    getState: () => ({ ...mockPageBlockStoreState, rootParentId: 'PAGE_3' }),
  })
  const getPageStoreFn = vi.fn((pageId: string) => registry.get(pageId))

  // Each page with one step to undo and one to redo, so either message has its button.
  const undoPages = new Map(
    ['PAGE_1', 'PAGE_3'].map((id) => [id, { undoStack: [{}], redoStack: [{}] }]),
  )

  return {
    toastMock: mock,
    mockUndo: undoFn,
    mockRedo: redoFn,
    mockLoad: loadFn,
    mockRenamePage: renamePageFn,
    mockNavigateToPage: vi.fn(),
    mockGetBlock: getBlockFn,
    mockGetPageStore: getPageStoreFn,
    mockPageBlockRegistry: registry,
    mockUndoPages: undoPages,
  }
})

// -- vi.mock calls (hoisted to top — only reference vi.hoisted vars) ----------

vi.mock('sonner', () => ({ toast: toastMock }))

vi.mock('@/stores/navigation', () => ({
  useNavigationStore: {
    getState: vi.fn(() => ({
      currentView: 'page-editor',
    })),
    // `@/stores/blocks` registers a module-level cross-store subscription.
    subscribe: vi.fn(() => () => {}),
  },
}))

// It records each move of the stores mocked here.
vi.mock('@/stores/navigation-history', () => ({ periodStart: vi.fn(() => '') }))

vi.mock('@/stores/tabs', () => ({
  useTabsStore: {
    getState: vi.fn(() => ({
      tabs: [
        { id: '0', pageStack: [{ pageId: 'PAGE_1', title: 'Test Page' }], label: 'Test Page' },
      ],
      activeTabIndex: 0,
      renamePage: mockRenamePage,
      navigateToPage: mockNavigateToPage,
    })),
    // `@/stores/blocks` registers a module-level cross-store subscription.
    subscribe: vi.fn(() => () => {}),
  },
  selectPageStack: (state: { tabs: { pageStack: unknown[] }[]; activeTabIndex: number }) =>
    state.tabs[state.activeTabIndex]?.pageStack ?? [],
}))

vi.mock('@/stores/undo', () => ({
  NOTHING_LEFT: 'nothing-left',
  latestUndoEntry: (pageId: string) => mockUndoPages.get(pageId)?.undoStack[0],
  newestInView: () => null,
  useUndoStore: {
    getState: vi.fn(() => ({
      undo: mockUndo,
      redo: mockRedo,
      beginView: vi.fn(),
      pages: mockUndoPages,
    })),
    subscribe: vi.fn(() => () => {}),
  },
}))

vi.mock('@/stores/page-blocks', () => ({
  getPageStore: mockGetPageStore,
  forEachLivePageStoreGroup: (fn: (pageId: string, stores: unknown[]) => void) => {
    // A day's page has a second tree where its embed is open beside it.
    for (const [pageId, store] of mockPageBlockRegistry) fn(pageId, [{ ...store }, store])
  },
}))

// `refreshAfterUndoRedo` now calls the generated
// `commands.getBlock`, so mocking only the hand-written wrapper no longer
// intercepts. Back the generated surface instead, resolving the same
// typed-result envelope `unwrap` expects.
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      getBlock: (...args: unknown[]) =>
        mockGetBlock(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

vi.mock('@/lib/announcer', () => ({
  announce: vi.fn(),
}))

// A spy that still drops the caches; which caches is `derived-caches.test.ts`.
vi.mock('@/hooks/derived-caches', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/derived-caches')>()
  return { invalidateDerivedCaches: vi.fn(actual.invalidateDerivedCaches) }
})

import { toast } from 'sonner'

import { invalidateDerivedCaches } from '@/hooks/derived-caches'
import { announce } from '@/lib/announcer'
import { __resetLastInteractedTreeForTests, markTreeInteracted } from '@/lib/last-interacted-tree'
import { type NameChange, subscribeToNameChanges } from '@/lib/name-change-bus'
import { useBlockStore } from '@/stores/blocks'
import { useNavigationStore } from '@/stores/navigation'
import { keyFor, useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { NOTHING_LEFT, useUndoStore } from '@/stores/undo'

const mockedToast = vi.mocked(toast)
const mockedToastError = vi.mocked(toast.error)
const mockedAnnounce = vi.mocked(announce)
const mockedNavGetState = vi.mocked(useNavigationStore.getState)
const mockedTabsGetState = vi.mocked(useTabsStore.getState)
const mockedUndoGetState = vi.mocked(useUndoStore.getState)
const mockedUndoSubscribe = vi.mocked(useUndoStore.subscribe)

// -- Minimal renderHook (matches project pattern) -----------------------------

function renderHook(hookFn: () => void): { unmount: () => void } {
  const container = document.createElement('div')
  document.body.append(container)
  let root: Root

  function TestComponent(): null {
    hookFn()
    return null
  }

  act(() => {
    root = createRoot(container)
    root.render(createElement(TestComponent))
  })

  return {
    unmount() {
      act(() => {
        root.unmount()
      })
      container.remove()
    },
  }
}

// -- Setup / teardown ---------------------------------------------------------

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
  __resetLastInteractedTreeForTests()
  useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })
  // Real singleton — the roving-editor guard reads `focusedBlockId` from it.
  useBlockStore.setState({
    focusedBlockId: null,
    selectedBlockIds: [],
    selectionAnchorId: null,
    selectionFocusId: null,
  })
  // Pin a deterministic active space so `useResolveStore.set`
  // composes its key with a known prefix.
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })

  // Reset default mock return values
  mockedNavGetState.mockReturnValue({
    currentView: 'page-editor',
  } as unknown as ReturnType<typeof useNavigationStore.getState>)
  mockedTabsGetState.mockReturnValue({
    tabs: [{ id: '0', pageStack: [{ pageId: 'PAGE_1', title: 'Test Page' }], label: 'Test Page' }],
    activeTabIndex: 0,
    renamePage: mockRenamePage,
    navigateToPage: mockNavigateToPage,
  } as unknown as ReturnType<typeof useTabsStore.getState>)

  mockedUndoGetState.mockReturnValue({
    undo: mockUndo,
    redo: mockRedo,
    beginView: vi.fn(),
    pages: mockUndoPages,
  } as unknown as ReturnType<typeof useUndoStore.getState>)

  mockLoad.mockResolvedValue(undefined)
  mockGetBlock.mockResolvedValue(null)
})

afterEach(() => {
  vi.restoreAllMocks()
})

// -- Tests --------------------------------------------------------------------

describe('useUndoShortcuts', () => {
  it('Ctrl+Z dispatches undo(pageId) when on page-editor view', () => {
    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    expect(mockUndo).toHaveBeenCalledWith('PAGE_1')
    expect(mockUndo).toHaveBeenCalledTimes(1)

    unmount()
  })

  it('Ctrl+Y dispatches redo(pageId) when on page-editor view', () => {
    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'y', ctrlKey: true })

    expect(mockRedo).toHaveBeenCalledWith('PAGE_1')
    expect(mockRedo).toHaveBeenCalledTimes(1)

    unmount()
  })

  it('does NOT fire when currentView is not page-editor', () => {
    mockedNavGetState.mockReturnValue({
      currentView: 'journal',
    } as unknown as ReturnType<typeof useNavigationStore.getState>)
    mockedTabsGetState.mockReturnValue({
      tabs: [{ id: '0', pageStack: [], label: '' }],
      activeTabIndex: 0,
      renamePage: mockRenamePage,
      navigateToPage: mockNavigateToPage,
    } as unknown as ReturnType<typeof useTabsStore.getState>)

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })
    fireEvent.keyDown(document, { key: 'y', ctrlKey: true })

    expect(mockUndo).not.toHaveBeenCalled()
    expect(mockRedo).not.toHaveBeenCalled()

    unmount()
  })

  it('does nothing in a view of neither a page nor a journal, though a tab holds a page', () => {
    mockedNavGetState.mockReturnValue({
      currentView: 'pages',
    } as unknown as ReturnType<typeof useNavigationStore.getState>)
    const { unmount } = renderHook(() => useUndoShortcuts())

    // The key is left to the browser.
    expect(fireEvent.keyDown(document, { key: 'z', ctrlKey: true })).toBe(true)

    expect(mockUndo).not.toHaveBeenCalled()
    expect(mockedToast).not.toHaveBeenCalled()

    unmount()
  })

  describe('a press made while a block’s own undo runs', () => {
    it('waits, and runs in its own direction in the block the editor is back on', async () => {
      const { unmount } = renderHook(() => useUndoShortcuts())
      const first = deferred<void>()
      const ran: string[] = []
      const editor = (direction: 'undo' | 'redo') => {
        ran.push(direction)
        return ran.length === 1 ? first.promise : Promise.resolve()
      }

      runBlockPageHistory('undo', editor)
      expect(fireEvent.keyDown(document, { key: 'y', ctrlKey: true })).toBe(false)
      expect(ran).toEqual(['undo'])

      first.resolve()
      await vi.waitFor(() => expect(ran).toEqual(['undo', 'redo']))
      expect(mockUndo).not.toHaveBeenCalled()
      expect(mockRedo).not.toHaveBeenCalled()

      unmount()
    })

    it('is one press, the last, however many were made', async () => {
      const first = deferred<void>()
      const ran: string[] = []
      const editor = (direction: 'undo' | 'redo') => {
        ran.push(direction)
        return ran.length === 1 ? first.promise : Promise.resolve()
      }

      runBlockPageHistory('undo', editor)
      const taken = [runBlockPageHistory('undo', editor), runBlockPageHistory('redo', editor)]
      first.resolve()
      await new Promise((resolve) => setTimeout(resolve))

      // Both are kept from the browser, which would undo on its own.
      expect(taken).toEqual([true, true])
      expect(ran).toEqual(['undo', 'redo'])
    })

    it('is not a held key’s repeat', async () => {
      const { unmount } = renderHook(() => useUndoShortcuts())
      const first = deferred<void>()
      const editor = vi.fn(() => first.promise)

      runBlockPageHistory('undo', editor)
      expect(fireEvent.keyDown(document, { key: 'z', ctrlKey: true, repeat: true })).toBe(false)
      first.resolve()
      await new Promise((resolve) => setTimeout(resolve))

      expect(editor).toHaveBeenCalledOnce()
      expect(mockUndo).not.toHaveBeenCalled()

      unmount()
    })

    it.each([
      ['takes the page’s next step with no block to go back to', false, 1],
      ['goes with the view it was made in', true, 0],
    ])('%s', async (_, viewLeft, undone) => {
      const { unmount } = renderHook(() => useUndoShortcuts())
      const first = deferred<void>()
      let editing = true
      const editor = () => (editing ? first.promise : null)

      runBlockPageHistory('undo', editor)
      fireEvent.keyDown(document, { key: 'z', ctrlKey: true })
      editing = false
      if (viewLeft) mockedUndoGetState.mockReturnValue({ ...useUndoStore.getState(), viewStart: 1 })
      first.resolve()
      await new Promise((resolve) => setTimeout(resolve))

      expect(mockUndo).toHaveBeenCalledTimes(undone)

      unmount()
    })
  })

  it('does NOT fire when pageStack is empty', () => {
    mockedNavGetState.mockReturnValue({
      currentView: 'page-editor',
    } as unknown as ReturnType<typeof useNavigationStore.getState>)
    mockedTabsGetState.mockReturnValue({
      tabs: [{ id: '0', pageStack: [], label: '' }],
      activeTabIndex: 0,
      renamePage: mockRenamePage,
      navigateToPage: mockNavigateToPage,
    } as unknown as ReturnType<typeof useTabsStore.getState>)

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    expect(mockUndo).not.toHaveBeenCalled()

    unmount()
  })

  it('does NOT fire when target is contentEditable', () => {
    const { unmount } = renderHook(() => useUndoShortcuts())

    const editable = document.createElement('div')
    editable.contentEditable = 'true'
    // jsdom may not fully implement isContentEditable — set it explicitly
    Object.defineProperty(editable, 'isContentEditable', { value: true })
    document.body.append(editable)

    fireEvent.keyDown(editable, { key: 'z', ctrlKey: true })

    expect(mockUndo).not.toHaveBeenCalled()

    editable.remove()
    unmount()
  })

  it('does NOT fire when target is INPUT element', () => {
    const { unmount } = renderHook(() => useUndoShortcuts())

    const input = document.createElement('input')
    document.body.append(input)

    fireEvent.keyDown(input, { key: 'z', ctrlKey: true })

    expect(mockUndo).not.toHaveBeenCalled()

    input.remove()
    unmount()
  })

  it('does NOT fire when target is TEXTAREA element', () => {
    const { unmount } = renderHook(() => useUndoShortcuts())

    const textarea = document.createElement('textarea')
    document.body.append(textarea)

    fireEvent.keyDown(textarea, { key: 'z', ctrlKey: true })

    expect(mockUndo).not.toHaveBeenCalled()

    textarea.remove()
    unmount()
  })

  // While the roving block editor is mounted (a block is
  // focused), a `data-editor-portal` overlay (context menu, date picker) can
  // hold DOM focus on a plain <button>: the editor's blur is suppressed, so
  // it stays mounted with unflushed edits. The contentEditable/INPUT/TEXTAREA
  // guard doesn't cover that target, so page-level undo would revert ops the
  // dirty editor later flushes right back (also wiping the redo stack).
  // Page-level undo/redo must therefore bail while a block editor is active.
  describe('roving-editor guard (finding 41)', () => {
    it('does NOT fire page undo while a block editor is mounted and focus is on a portal button', () => {
      useBlockStore.setState({ focusedBlockId: 'BLOCK_A' })

      const { unmount } = renderHook(() => useUndoShortcuts())

      // Simulate a focused context-menu item: a plain button, not an
      // editable element, so the tag guard alone does not skip it.
      const menuItem = document.createElement('button')
      document.body.append(menuItem)

      fireEvent.keyDown(menuItem, { key: 'z', ctrlKey: true })

      expect(mockUndo).not.toHaveBeenCalled()

      menuItem.remove()
      unmount()
    })

    it('does NOT fire page redo while a block editor is mounted', () => {
      useBlockStore.setState({ focusedBlockId: 'BLOCK_A' })

      const { unmount } = renderHook(() => useUndoShortcuts())

      const menuItem = document.createElement('button')
      document.body.append(menuItem)

      fireEvent.keyDown(menuItem, { key: 'y', ctrlKey: true })
      fireEvent.keyDown(menuItem, { key: 'z', ctrlKey: true, shiftKey: true })

      expect(mockRedo).not.toHaveBeenCalled()

      menuItem.remove()
      unmount()
    })

    it('fires page undo again once the editor unmounted (focus cleared)', () => {
      useBlockStore.setState({ focusedBlockId: null })

      const { unmount } = renderHook(() => useUndoShortcuts())

      const menuItem = document.createElement('button')
      document.body.append(menuItem)

      fireEvent.keyDown(menuItem, { key: 'z', ctrlKey: true })

      expect(mockUndo).toHaveBeenCalledWith('PAGE_1')

      menuItem.remove()
      unmount()
    })
  })

  it('does NOT fire while a question is open, which can be about the change it would undo', () => {
    const question = document.createElement('div')
    question.setAttribute('data-question', '')
    question.setAttribute('data-state', 'open')
    const button = document.createElement('button')
    question.append(button)
    document.body.append(question)
    onTestFinished(() => question.remove())
    const { unmount } = renderHook(() => useUndoShortcuts())
    onTestFinished(unmount)

    // `false`: the browser's own undo is stopped too.
    expect(fireEvent.keyDown(button, { key: 'z', ctrlKey: true })).toBe(false)
    expect(fireEvent.keyDown(button, { key: 'y', ctrlKey: true })).toBe(false)

    expect(mockUndo).not.toHaveBeenCalled()
    expect(mockRedo).not.toHaveBeenCalled()

    // Answered, it holds the focus until it has slid away.
    question.setAttribute('data-state', 'closed')
    fireEvent.keyDown(button, { key: 'z', ctrlKey: true })
    expect(mockUndo).toHaveBeenCalledExactlyOnceWith('PAGE_1')
  })

  it('leaves the page behind a dialog alone, and not the one beside a side panel', () => {
    const surface = document.createElement('div')
    surface.setAttribute('role', 'dialog')
    surface.setAttribute('data-slot', 'dialog-content')
    surface.setAttribute('data-state', 'open')
    const button = document.createElement('button')
    surface.append(button)
    document.body.append(surface)
    onTestFinished(() => surface.remove())
    const { unmount } = renderHook(() => useUndoShortcuts())
    onTestFinished(unmount)

    expect(fireEvent.keyDown(button, { key: 'z', ctrlKey: true })).toBe(false)
    // A click on what takes no focus leaves the key to the document.
    expect(fireEvent.keyDown(document.body, { key: 'y', ctrlKey: true })).toBe(false)
    expect(mockUndo).not.toHaveBeenCalled()
    expect(mockRedo).not.toHaveBeenCalled()

    surface.setAttribute('data-slot', 'sheet-content')
    surface.setAttribute('data-dialog', '')
    expect(fireEvent.keyDown(button, { key: 'z', ctrlKey: true })).toBe(false)
    expect(mockUndo).not.toHaveBeenCalled()

    surface.removeAttribute('data-dialog')
    fireEvent.keyDown(button, { key: 'z', ctrlKey: true })
    expect(mockUndo).toHaveBeenCalledExactlyOnceWith('PAGE_1')
  })

  it('Cmd+Z works (metaKey for Mac)', () => {
    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', metaKey: true })

    expect(mockUndo).toHaveBeenCalledWith('PAGE_1')

    unmount()
  })

  it('Ctrl+Shift+Z dispatches redo (Linux/Windows convention)', () => {
    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true, shiftKey: true })

    expect(mockUndo).not.toHaveBeenCalled()
    expect(mockRedo).toHaveBeenCalledWith('PAGE_1')

    unmount()
  })

  it('Ctrl+Shift+Z (uppercase key) dispatches redo', () => {
    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'Z', ctrlKey: true, shiftKey: true })

    expect(mockUndo).not.toHaveBeenCalled()
    expect(mockRedo).toHaveBeenCalledWith('PAGE_1')

    unmount()
  })

  it('Ctrl+Z calls preventDefault', () => {
    const { unmount } = renderHook(() => useUndoShortcuts())

    const event = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    const spy = vi.spyOn(event, 'preventDefault')
    document.dispatchEvent(event)

    expect(spy).toHaveBeenCalled() // no-args by contract

    unmount()
  })

  it('Ctrl+Y calls preventDefault', () => {
    const { unmount } = renderHook(() => useUndoShortcuts())

    const event = new KeyboardEvent('keydown', {
      key: 'y',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    const spy = vi.spyOn(event, 'preventDefault')
    document.dispatchEvent(event)

    expect(spy).toHaveBeenCalled() // no-args by contract

    unmount()
  })

  it('uses the last page in the stack for pageId', () => {
    mockedNavGetState.mockReturnValue({
      currentView: 'page-editor',
    } as unknown as ReturnType<typeof useNavigationStore.getState>)
    mockedTabsGetState.mockReturnValue({
      tabs: [
        {
          id: '0',
          pageStack: [
            { pageId: 'PAGE_1', title: 'First' },
            { pageId: 'PAGE_2', title: 'Second' },
            { pageId: 'PAGE_3', title: 'Third' },
          ],
          label: 'Third',
        },
      ],
      activeTabIndex: 0,
      renamePage: mockRenamePage,
      navigateToPage: mockNavigateToPage,
    } as unknown as ReturnType<typeof useTabsStore.getState>)

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    expect(mockUndo).toHaveBeenCalledWith('PAGE_3')

    unmount()
  })

  it('removes event listener on unmount', () => {
    const removeSpy = vi.spyOn(document, 'removeEventListener')

    const { unmount } = renderHook(() => useUndoShortcuts())

    unmount()

    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function))

    removeSpy.mockRestore()
  })
})

// Ctrl+Z stops at the start of the visit to the page (#7599).
describe('nothing left to undo from this visit', () => {
  const setPendingHistoryPage = vi.fn()
  const setView = vi.fn()

  beforeEach(() => {
    mockedNavGetState.mockReturnValue({
      currentView: 'page-editor',
      setPendingHistoryPage,
      setView,
    } as unknown as ReturnType<typeof useNavigationStore.getState>)
    useResolveStore.getState().set('PAGE_1', 'Test Page', false)
  })

  it('says so in one message each press renews, and offers the page’s history', async () => {
    mockUndo.mockResolvedValue(NOTHING_LEFT)
    mockedToast.mockReturnValueOnce('first')

    expect(await performPageUndo('PAGE_1')).toBe(false)
    expect(toastMock.dismiss).not.toHaveBeenCalledWith('first')
    expect(await performPageUndo('PAGE_1')).toBe(false)

    expect(mockedToast).toHaveBeenCalledTimes(2)
    const [message, options] = mockedToast.mock.calls[0] ?? []
    expect(message).toBe('Nothing left to undo from this visit.')
    expect(options).toMatchObject({ duration: 5000 })
    expect(toastMock.dismiss).toHaveBeenCalledWith('first')
    // Nothing changed, so nothing is read again.
    expect(mockLoad).not.toHaveBeenCalled()

    const action = options?.action as { label: string; onClick: () => void }
    expect(action.label).toBe('Open history')
    action.onClick()
    expect(setPendingHistoryPage).toHaveBeenCalledExactlyOnceWith({
      id: 'PAGE_1',
      title: 'Test Page',
    })
    expect(setView).toHaveBeenCalledExactlyOnceWith('history')
  })

  it.each(['onAutoClose', 'onDismiss'] as const)(
    'stops watching the store when the message goes by itself (%s)',
    async (gone) => {
      mockUndo.mockResolvedValue(NOTHING_LEFT)
      const stopWatching = vi.fn()
      mockedUndoSubscribe.mockReturnValueOnce(stopWatching)

      await performPageUndo('PAGE_1')
      expect(stopWatching).not.toHaveBeenCalled()
      mockedToast.mock.calls[0]?.[1]?.[gone]?.({ id: 'first' })

      expect(stopWatching).toHaveBeenCalledOnce()
    },
  )

  it('a message that makes way for the next no longer watches the store', async () => {
    mockUndo.mockResolvedValue(NOTHING_LEFT)
    const stopWatching = vi.fn()
    mockedUndoSubscribe.mockReturnValueOnce(stopWatching)

    await performPageUndo('PAGE_1')
    await performPageUndo('PAGE_1')

    expect(stopWatching).toHaveBeenCalledOnce()
  })

  it('is not said after an undo that failed, which the store has told', async () => {
    mockUndo.mockResolvedValue(null)

    expect(await performPageUndo('PAGE_1')).toBe(false)

    expect(mockedToast).not.toHaveBeenCalled()
  })
})

// The journal mounts one page per day, so Ctrl+Z / Ctrl+Y outside a
// block act on the day the user last worked in (the last-interacted tree), and
// only with no such day say where undo acts.
describe('journal view undo/redo', () => {
  const NO_DAY_YET = 'Nothing to undo or redo in this view.'

  beforeEach(() => {
    mockedNavGetState.mockReturnValue({
      currentView: 'journal',
    } as unknown as ReturnType<typeof useNavigationStore.getState>)
    mockedTabsGetState.mockReturnValue({
      tabs: [{ id: '0', pageStack: [], label: '' }],
      activeTabIndex: 0,
      renamePage: mockRenamePage,
      navigateToPage: mockNavigateToPage,
    } as unknown as ReturnType<typeof useTabsStore.getState>)
  })

  /** The user last worked in the tree of `pageId`'s mounted store. */
  function interactWith(pageId: string): void {
    markTreeInteracted(mockPageBlockRegistry.get(pageId) as object)
  }

  it('Ctrl+Z undoes the page of the day last worked in', () => {
    interactWith('PAGE_3')
    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    expect(mockUndo.mock.calls).toEqual([['PAGE_3']])
    expect(mockedToast).not.toHaveBeenCalledWith(NO_DAY_YET, expect.anything())

    unmount()
  })

  it('Ctrl+Y redoes the page of the day last worked in', () => {
    interactWith('PAGE_3')
    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'y', ctrlKey: true })

    expect(mockRedo.mock.calls).toEqual([['PAGE_3']])
    expect(mockUndo).not.toHaveBeenCalled()

    unmount()
  })

  it('follows the day worked in most recently', () => {
    interactWith('PAGE_3')
    interactWith('PAGE_1')
    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    expect(mockUndo.mock.calls).toEqual([['PAGE_1']])

    unmount()
  })

  it('with nothing changed in the view and no day worked in yet, says there is nothing to undo', () => {
    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })
    fireEvent.keyDown(document, { key: 'y', ctrlKey: true })

    expect(mockUndo).not.toHaveBeenCalled()
    expect(mockRedo).not.toHaveBeenCalled()
    expect(mockedToast.mock.calls).toEqual([
      [NO_DAY_YET, { duration: 2500 }],
      [NO_DAY_YET, { duration: 2500 }],
    ])
    expect(mockedAnnounce).not.toHaveBeenCalled()

    unmount()
  })

  it('calls preventDefault for Ctrl+Z in journal view', () => {
    const { unmount } = renderHook(() => useUndoShortcuts())

    const event = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    const spy = vi.spyOn(event, 'preventDefault')
    document.dispatchEvent(event)

    expect(spy).toHaveBeenCalled()

    unmount()
  })

  it('does NOT toast or intercept unrelated keystrokes in journal view', () => {
    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'a', ctrlKey: true })

    expect(mockedToast).not.toHaveBeenCalled()
    expect(mockedAnnounce).not.toHaveBeenCalled()

    unmount()
  })

  it('the focused-block guard still short-circuits in journal view (in-editor undo owns Ctrl+Z)', () => {
    interactWith('PAGE_3')
    useBlockStore.setState({ focusedBlockId: 'BLOCK_A' })

    const { unmount } = renderHook(() => useUndoShortcuts())

    const menuItem = document.createElement('button')
    document.body.append(menuItem)

    fireEvent.keyDown(menuItem, { key: 'z', ctrlKey: true })

    expect(mockUndo).not.toHaveBeenCalled()
    expect(mockedToast).not.toHaveBeenCalled()
    expect(mockedAnnounce).not.toHaveBeenCalled()

    menuItem.remove()
    unmount()
  })
})

describe('error handling', () => {
  it('reports a rejected undo and redo as having reversed nothing', async () => {
    mockUndo.mockRejectedValueOnce(new Error('undo failed'))
    mockRedo.mockRejectedValueOnce(new Error('redo failed'))
    expect(await performPageUndo('PAGE_1')).toBe(false)
    expect(await performPageRedo('PAGE_1')).toBe(false)
  })

  it('shows error toast when undo rejects', async () => {
    mockUndo.mockRejectedValueOnce(new Error('undo failed'))

    const { unmount } = renderHook(() => useUndoShortcuts())

    // Should not throw synchronously
    expect(() => {
      fireEvent.keyDown(document, { key: 'z', ctrlKey: true })
    }).not.toThrow()

    expect(mockUndo).toHaveBeenCalledWith('PAGE_1')

    await vi.waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Undo failed')
    })

    unmount()
  })

  it('shows error toast when redo rejects', async () => {
    mockRedo.mockRejectedValueOnce(new Error('redo failed'))

    const { unmount } = renderHook(() => useUndoShortcuts())

    expect(() => {
      fireEvent.keyDown(document, { key: 'y', ctrlKey: true })
    }).not.toThrow()

    expect(mockRedo).toHaveBeenCalledWith('PAGE_1')

    await vi.waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Redo failed')
    })

    unmount()
  })
})

describe('pages and tags renamed with the page', () => {
  it('reads their titles again, and not those of the page and its blocks', async () => {
    const asked: unknown[] = []
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        batch_resolve: ({ ids }) => {
          asked.push(ids)
          return [{ id: 'PAGE_2', title: 'Health/Sleep', block_type: 'page', deleted: false }]
        },
      }),
    )
    const blocks = (...ids: string[]) => ({
      getState: () => ({ blocksById: new Map(ids.map((id) => [id, { id }])) }),
    })
    // `GONE` is off the page once the step is undone, `BACK` on it only then.
    mockGetPageStore.mockReturnValue(blocks('BACK'))
    mockGetPageStore.mockReturnValueOnce(blocks('GONE'))
    onTestFinished(() => void mockGetPageStore.mockReset())
    mockUndo.mockResolvedValueOnce({
      changeType: 'edit_block',
      changeCount: 4,
      blockIds: ['PAGE_1', 'GONE', 'BACK', 'PAGE_2'],
    })

    await performPageUndo('PAGE_1')

    expect(asked).toEqual([['PAGE_2']])

    // The page has been left: no store of it is mounted.
    mockGetPageStore.mockReset().mockReturnValue(undefined)
    mockUndo.mockResolvedValueOnce({
      changeType: 'edit_block',
      changeCount: 2,
      blockIds: ['PAGE_1', 'PAGE_3'],
    })
    await performPageUndo('PAGE_1')
    expect(asked).toEqual([['PAGE_2'], ['PAGE_3']])
    expect(mockRenamePage).toHaveBeenCalledWith('PAGE_2', 'Health/Sleep')
  })
})

describe('toast feedback', () => {
  it('shows a toast after successful undo', async () => {
    mockUndo.mockResolvedValueOnce({ changeType: 'edit_block', changeCount: 1, blockIds: [] })

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    // Wait for the promise .then() to resolve
    await vi.waitFor(() => {
      expect(mockedToast).toHaveBeenCalledWith(
        'Undid edit',
        expect.objectContaining({ duration: 5000 }),
      )
    })

    unmount()
  })

  it('does NOT show toast when undo returns null (nothing to undo)', async () => {
    mockUndo.mockResolvedValueOnce(null)

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    // Drain microtasks: the .then() callback + the async function it wraps
    await Promise.resolve()
    await Promise.resolve()

    expect(mockedToast).not.toHaveBeenCalled()

    unmount()
  })

  it('shows a toast after successful redo', async () => {
    mockRedo.mockResolvedValueOnce({ changeType: 'edit_block', changeCount: 1, blockIds: [] })

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'y', ctrlKey: true })

    await vi.waitFor(() => {
      expect(mockedToast).toHaveBeenCalledWith(
        'Redid edit',
        expect.objectContaining({ duration: 5000 }),
      )
    })

    unmount()
  })

  it('does NOT show toast when redo returns null (nothing to redo)', async () => {
    mockRedo.mockResolvedValueOnce(null)

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'y', ctrlKey: true })

    // Drain microtasks: the .then() callback + the async function it wraps
    await Promise.resolve()
    await Promise.resolve()

    expect(mockedToast).not.toHaveBeenCalled()

    unmount()
  })

  it.each([
    ['create_block', 'Undid new block'],
    ['edit_block', 'Undid edit'],
    ['delete_block', 'Undid delete'],
    ['move_block', 'Undid move'],
    ['set_property', 'Undid property change'],
    ['add_tag', 'Undid tag'],
    ['remove_tag', 'Undid tag'],
  ])('shows op-type-aware toast for undo of %s', async (changeType, expected) => {
    mockUndo.mockResolvedValueOnce({ changeType, changeCount: 1, blockIds: [] })

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    await vi.waitFor(() => {
      expect(mockedToast).toHaveBeenCalledWith(
        expected,
        expect.objectContaining({ duration: 5000 }),
      )
    })

    unmount()
  })

  it('offers to open the page whose delete it undid, which that delete had closed', async () => {
    mockUndo.mockResolvedValueOnce({
      changeType: 'delete_block',
      changeCount: 1,
      block_id: 'PAGE_1',
      blockIds: ['PAGE_1'],
    })
    renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    const action = await vi.waitFor(() => {
      const options = mockedToast.mock.calls.at(-1)?.[1] as {
        action?: { label: string; onClick: () => void }
      }
      expect(options.action?.label).toBe('Open')
      return options.action
    })
    action?.onClick()
    expect(mockNavigateToPage).toHaveBeenCalledExactlyOnceWith('PAGE_1', expect.any(String))
    expect(mockRedo).not.toHaveBeenCalled()
  })

  it.each([
    ['create_block', 'Redid new block'],
    ['edit_block', 'Redid edit'],
    ['delete_block', 'Redid delete'],
    ['move_block', 'Redid move'],
    ['set_property', 'Redid property change'],
  ])('shows op-type-aware toast for redo of %s', async (changeType, expected) => {
    mockRedo.mockResolvedValueOnce({ changeType, changeCount: 1, blockIds: [] })

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'y', ctrlKey: true })

    await vi.waitFor(() => {
      expect(mockedToast).toHaveBeenCalledWith(
        expected,
        expect.objectContaining({ duration: 5000 }),
      )
    })

    unmount()
  })

  it('falls back to "Undone" for unknown op type', async () => {
    mockUndo.mockResolvedValueOnce({ changeType: 'unknown_op_xyz', changeCount: 1, blockIds: [] })

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    await vi.waitFor(() => {
      expect(mockedToast).toHaveBeenCalledWith(
        'Undone',
        expect.objectContaining({ duration: 5000 }),
      )
    })

    unmount()
  })

  it('falls back to "Redone" for unknown op type', async () => {
    mockRedo.mockResolvedValueOnce({ changeType: 'unknown_op_xyz', changeCount: 1, blockIds: [] })

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'y', ctrlKey: true })

    await vi.waitFor(() => {
      expect(mockedToast).toHaveBeenCalledWith(
        'Redone',
        expect.objectContaining({ duration: 5000 }),
      )
    })

    unmount()
  })
})

describe('refresh after undo/redo', () => {
  it('reloads block store after successful undo', async () => {
    mockUndo.mockResolvedValueOnce({ changeType: 'edit_block', changeCount: 1, blockIds: [] })
    mockGetBlock.mockResolvedValueOnce({ id: 'PAGE_1', content: 'Reverted Title' })

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    await vi.waitFor(() => {
      expect(mockLoad).toHaveBeenCalled() // no-args by contract
    })

    unmount()
  })

  it('updates nav store page title after successful undo', async () => {
    mockUndo.mockResolvedValueOnce({ changeType: 'edit_block', changeCount: 1, blockIds: [] })
    mockGetBlock.mockResolvedValueOnce({ id: 'PAGE_1', content: 'Reverted Title' })

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    await vi.waitFor(() => {
      expect(mockRenamePage).toHaveBeenCalledWith('PAGE_1', 'Reverted Title')
    })

    unmount()
  })

  it('leaves the titles alone when the page has no text', async () => {
    mockUndo.mockResolvedValueOnce({ changeType: 'edit_block', changeCount: 1, blockIds: [] })
    mockGetBlock.mockResolvedValueOnce({ id: 'PAGE_1', content: '' })

    expect(await performPageUndo('PAGE_1')).toBe(true)
    expect(mockRenamePage).not.toHaveBeenCalled()
  })

  // The straddle case. `renamePage`'s fan-out runs THREE awaits after
  // the keystroke (the undo IPC, `load()`, `getBlock`), which is ample room
  // for the user to switch spaces. The name-change event must be labelled
  // with the space the undo was invoked in, NOT the space that happens to be
  // live when the emit finally runs. Threading the captured value keeps this
  // call site on the same "captured, not read-at-emit" contract as every
  // other bus publisher (see `@/stores/page-rename`'s docblock for exactly
  // what a fresh emit-time read would and would not break for a `renamed`
  // event specifically — this straddle does not corrupt SPACE_B's cache the
  // way an `added` mislabel would).
  it('labels the rename with the space the undo was invoked in, not the one live at emit', async () => {
    const events: NameChange[] = []
    const unsubscribe = subscribeToNameChanges((change) => events.push(change))

    // Hold the undo IPC open so the space switch lands strictly between the
    // keystroke and the fan-out.
    let settleUndo: (result: unknown) => void = () => {}
    mockUndo.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settleUndo = resolve
        }),
    )
    mockGetBlock.mockResolvedValueOnce({ id: 'PAGE_1', content: 'Reverted Title' })

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    // The user switches spaces while the undo is still in flight.
    act(() => {
      useSpaceStore.setState({
        currentSpaceId: 'SPACE_B',
        availableSpaces: [
          { id: 'SPACE_TEST', name: 'Test', accent_color: null },
          { id: 'SPACE_B', name: 'B', accent_color: null },
        ],
        isReady: true,
      })
    })

    await act(async () => {
      settleUndo({ changeType: 'edit_block', changeCount: 1, blockIds: [] })
      await Promise.resolve()
    })

    await vi.waitFor(() => {
      expect(events).toHaveLength(2)
    })
    // The unscoped `invalidated` leads: `refreshAfterUndoRedo` drops
    // both picker caches before it attempts the best-effort title refresh
    // (see its docblock). It is deliberately NOT space-scoped, so it is the
    // 'renamed' event — the one this test is about — that still has to carry
    // the space the undo was invoked in.
    expect(events).toEqual([
      { kind: 'invalidated' },
      {
        kind: 'renamed',
        entity: 'page',
        id: 'PAGE_1',
        name: 'Reverted Title',
        spaceId: 'SPACE_TEST',
      },
    ])

    unsubscribe()
    unmount()
  })

  it('reloads block store after successful redo', async () => {
    mockRedo.mockResolvedValueOnce({ changeType: 'edit_block', changeCount: 1, blockIds: [] })
    mockGetBlock.mockResolvedValueOnce({ id: 'PAGE_1', content: 'Re-applied Title' })

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'y', ctrlKey: true })

    await vi.waitFor(() => {
      expect(mockLoad).toHaveBeenCalled() // no-args by contract
    })

    unmount()
  })

  it('does not reload when undo returns null', async () => {
    mockUndo.mockResolvedValueOnce(null)

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    // Drain microtasks: the .then() callback + the async function it wraps
    await Promise.resolve()
    await Promise.resolve()

    expect(mockLoad).not.toHaveBeenCalled()

    unmount()
  })

  // The restore half of every eviction publisher's pair. A page
  // deleted from the block tree's multi-select (or the Pages-view toolbar) is
  // EVICTED from the `[[` picker's per-space name cache; Ctrl+Z puts it back
  // in the DB and in the tree, and without this the cache never learns, so the
  // page stays unlinkable for the rest of the session. The undo store is
  // ref-addressed and reports only an op TYPE — it cannot name the rows a
  // reversal restored, and a delete cascades to nested pages besides — so the
  // honest signal is the unscoped drop, exactly as `usePageDeleteAction`'s
  // own undo does. See `refreshAfterUndoRedo`'s docblock.
  //
  // `getBlock` REJECTS here on purpose. The invalidation must not sit inside
  // the title-refresh `try`, whose failures are swallowed by contract: this is
  // the arm that fails if a later edit moves it in there.
  it('invalidates the picker name caches after an undo, even when the title refresh fails', async () => {
    const events: NameChange[] = []
    const unsubscribe = subscribeToNameChanges((change) => events.push(change))
    mockUndo.mockResolvedValueOnce({ changeType: 'edit_block', changeCount: 1, blockIds: [] })
    mockGetBlock.mockRejectedValueOnce(new Error('not found'))

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    await vi.waitFor(() => {
      expect(events).toEqual([{ kind: 'invalidated' }])
    })

    unsubscribe()
    unmount()
  })

  // An undone `set_property` can add or remove a key and fires no property
  // event; an undone `add_attachment` drops a row no list re-reads.
  it.each([
    ['an undo', 'z', mockUndo],
    ['a redo', 'y', mockRedo],
  ])('drops every derived cache after %s', async (_label, key, reverse) => {
    reverse.mockResolvedValueOnce({ type: 'reversed' })

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key, ctrlKey: true })

    await vi.waitFor(() => {
      expect(vi.mocked(invalidateDerivedCaches)).toHaveBeenCalledTimes(1)
    })

    unmount()
  })

  // Redo runs the same helper, and needs it for the same reason with the
  // polarity flipped: redoing a create, or undoing a delete and then redoing
  // it, moves rows the cache cannot enumerate either.
  it('invalidates the picker name caches after a redo', async () => {
    const events: NameChange[] = []
    const unsubscribe = subscribeToNameChanges((change) => events.push(change))
    mockRedo.mockResolvedValueOnce({ changeType: 'edit_block', changeCount: 1, blockIds: [] })
    mockGetBlock.mockRejectedValueOnce(new Error('not found'))

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'y', ctrlKey: true })

    await vi.waitFor(() => {
      expect(events).toEqual([{ kind: 'invalidated' }])
    })

    unsubscribe()
    unmount()
  })

  // NOT unconditional on the keystroke. A Ctrl+Z with nothing left to undo
  // returns `null` before `refreshAfterUndoRedo` is reached, so it must not
  // throw away a warm cache — the drop costs a full `list_all_pages_in_space`
  // re-fetch on the next picker read, and the whole point of the cache is to
  // avoid one per keystroke.
  it('does not invalidate when the undo reversed nothing', async () => {
    const events: NameChange[] = []
    const unsubscribe = subscribeToNameChanges((change) => events.push(change))
    mockUndo.mockResolvedValueOnce(null)

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    // Drain microtasks: the .then() callback + the async function it wraps.
    await Promise.resolve()
    await Promise.resolve()

    expect(events).toEqual([])
    expect(vi.mocked(invalidateDerivedCaches)).not.toHaveBeenCalled()

    unsubscribe()
    unmount()
  })

  it('handles getBlock failure gracefully (best-effort title refresh)', async () => {
    mockUndo.mockResolvedValueOnce({ changeType: 'edit_block', changeCount: 1, blockIds: [] })
    mockGetBlock.mockRejectedValueOnce(new Error('not found'))

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    await vi.waitFor(() => {
      expect(mockLoad).toHaveBeenCalled() // no-args by contract
    })

    // renamePage should NOT have been called since getBlock failed
    expect(mockRenamePage).not.toHaveBeenCalled()

    unmount()
  })

  it('updates resolve cache after successful undo', async () => {
    mockUndo.mockResolvedValueOnce({ changeType: 'edit_block', changeCount: 1, blockIds: [] })
    mockGetBlock.mockResolvedValueOnce({ id: 'PAGE_1', content: 'Reverted Title' })

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    await vi.waitFor(() => {
      const entry = useResolveStore.getState().cache.get(keyFor('SPACE_TEST', 'PAGE_1'))
      expect(entry).toEqual({ title: 'Reverted Title', deleted: false, resolved: true })
    })

    unmount()
  })

  it('does not update resolve cache when getBlock fails', async () => {
    mockUndo.mockResolvedValueOnce({ changeType: 'edit_block', changeCount: 1, blockIds: [] })
    mockGetBlock.mockRejectedValueOnce(new Error('not found'))

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    await vi.waitFor(() => {
      expect(mockLoad).toHaveBeenCalled() // no-args by contract
    })

    // Resolve cache should remain empty (getBlock failed, so set() was never called)
    expect(useResolveStore.getState().cache.size).toBe(0)

    unmount()
  })
})

// The Toaster is a polite live region, so the toast is what a screen reader
// hears; a second `announce()` of the same event would say it twice.
describe('screen reader feedback is the toast alone', () => {
  it('toasts a successful undo without a second "Undone" announcement', async () => {
    mockUndo.mockResolvedValueOnce({ changeType: 'edit_block', changeCount: 1, blockIds: [] })

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    await vi.waitFor(() => {
      expect(mockedToast).toHaveBeenCalledWith(
        'Undid edit',
        expect.objectContaining({ duration: 5000 }),
      )
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()

    unmount()
  })

  it('toasts a successful redo without a second "Redone" announcement', async () => {
    mockRedo.mockResolvedValueOnce({ changeType: 'edit_block', changeCount: 1, blockIds: [] })

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'y', ctrlKey: true })

    await vi.waitFor(() => {
      expect(mockedToast).toHaveBeenCalledWith(
        'Redid edit',
        expect.objectContaining({ duration: 5000 }),
      )
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()

    unmount()
  })

  it('toasts a rejected undo without a second "Undo failed" announcement', async () => {
    mockUndo.mockRejectedValueOnce(new Error('undo failed'))

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

    await vi.waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Undo failed')
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()

    unmount()
  })

  it('toasts a rejected redo without a second "Redo failed" announcement', async () => {
    mockRedo.mockRejectedValueOnce(new Error('redo failed'))

    const { unmount } = renderHook(() => useUndoShortcuts())

    fireEvent.keyDown(document, { key: 'y', ctrlKey: true })

    await vi.waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Redo failed')
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()

    unmount()
  })
})
