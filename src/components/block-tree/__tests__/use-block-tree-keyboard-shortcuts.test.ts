/**
 * Tests for useBlockTreeKeyboardShortcuts hook.
 *
 * Validates that each document-level keyboard shortcut dispatches
 * to the correct callback and that listeners are cleaned up.
 */

import { invoke } from '@tauri-apps/api/core'
import { fireEvent, renderHook, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { deleteResp, stubInvoke } from '@/__tests__/helpers/invoke'
import type { UseBlockTreeKeyboardShortcutsOptions } from '@/components/block-tree/use-block-tree-keyboard-shortcuts'
import { useBlockTreeKeyboardShortcuts } from '@/components/block-tree/use-block-tree-keyboard-shortcuts'
import { t } from '@/lib/i18n'
import { __resetLastInteractedTreeForTests } from '@/lib/last-interacted-tree'
import type { MountedIds, SelectAllScopeIds } from '@/lib/zoom-scope'
import { useBlockStore } from '@/stores/blocks'
import { createPageBlockStore } from '@/stores/page-blocks'

// Block cut/copy/paste reads/writes the system clipboard via the
// app's wrapper. Mock it so the tests assert the Document text a copy carries
// (`block-clipboard.test.ts` has its forms) without touching a real clipboard.
const mockWriteText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
const mockReadText = vi.fn<() => Promise<string>>().mockResolvedValue('')
const mockedInvoke = vi.mocked(invoke)
vi.mock('@/lib/clipboard', () => ({
  writeCopy: ({ documentText }: { documentText: string }) => mockWriteText(documentText),
  readText: () => mockReadText(),
}))

// The other mounted page stores (one per journal day) a cross-day copy or cut
// reads through `forEachPageStore`.
type PageStore = UseBlockTreeKeyboardShortcutsOptions['pageStore']
const mountedStores = vi.hoisted(() => [] as PageStore[])
vi.mock('@/stores/page-blocks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/page-blocks')>()),
  forEachPageStore: (fn: (pageId: string, store: PageStore) => void) =>
    mountedStores.forEach((store, i) => fn(`PAGE_${i}`, store)),
}))

/** A FlatBlock-shaped row for the page-store stub. */
interface StubRow {
  id: string
  depth: number
  parent_id: string | null
  content: string
}

/**
 * Page-store stub for the ownership gate and the cut/copy/paste
 * actions. `getState()` exposes `blocksById` (for `storeOwnsBlock`), `blocks`
 * (for the cut's selection roots), and the `removeMany` / `pasteBlocks` spies.
 */
function makePageStore(
  rows: Array<string | StubRow> = [],
): UseBlockTreeKeyboardShortcutsOptions['pageStore'] & {
  __removeMany: ReturnType<typeof vi.fn>
  __pasteBlocks: ReturnType<typeof vi.fn>
} {
  const blocks: StubRow[] = rows.map((r) =>
    typeof r === 'string' ? { id: r, depth: 0, parent_id: null, content: r } : r,
  )
  const blocksById = new Map(blocks.map((b) => [b.id, b]))
  const removeMany = vi.fn().mockResolvedValue({ failed: [], affectedPageIds: [], opRefs: [] })
  const pasteBlocks = vi.fn().mockResolvedValue([])
  const store = {
    getState: () => ({ blocksById, blocks, removeMany, pasteBlocks }),
    setState: vi.fn(),
    getInitialState: vi.fn(),
    subscribe: vi.fn(),
  } as unknown as UseBlockTreeKeyboardShortcutsOptions['pageStore']
  return Object.assign(store, { __removeMany: removeMany, __pasteBlocks: pasteBlocks })
}

/**
 * `visibleIds` is brand-gated (`MountedIds`) and `selectAllIds` carries
 * the separate `SelectAllScopeIds` kind, so this hook cannot feed the selection
 * anything but the list derived for that specific contract. These tests supply
 * plain fixtures rather than running the real `useBlockZoom` derivation, so
 * they stand in for it here.
 *
 * Deliberately file-local helpers: the brand's whole point is that production
 * code has no reachable way to mint one, so these must not become shared,
 * importable exports.
 */
const mountScoped = (ids: readonly string[]): MountedIds => ids as MountedIds
const selectAllScoped = (ids: readonly string[]): SelectAllScopeIds => ids as SelectAllScopeIds

/**
 * Overrides accept plain `string[]` for the brand-gated id lists — a test
 * fixture is standing in for the derivation, so the brand is applied once,
 * here, rather than at every call site.
 */
type OptionOverrides = Partial<
  Omit<UseBlockTreeKeyboardShortcutsOptions, 'selectAllIds' | 'visibleIds'>
> & {
  selectAllIds?: string[]
  visibleIds?: string[]
  /** Written to the store: the hook reads the global selection at dispatch (#5447). */
  selectedBlockIds?: string[]
}

function makeOptions(overrides: OptionOverrides = {}): UseBlockTreeKeyboardShortcutsOptions {
  const { selectAllIds, visibleIds, selectedBlockIds, ...rest } = overrides
  if (selectedBlockIds) useBlockStore.setState({ selectedBlockIds })
  return {
    focusedBlockId: 'BLOCK_1',
    pageStore: makePageStore(['BLOCK_1', 'BLOCK_2']),
    foldableSet: new Set(['BLOCK_1']),
    selectAllIds: selectAllScoped(selectAllIds ?? ['BLOCK_1', 'BLOCK_2']),
    visibleIds: mountScoped(visibleIds ?? ['BLOCK_1', 'BLOCK_2']),
    toggleCollapse: vi.fn(),
    rawSelectAll: vi.fn(),
    extendSelection: vi.fn(),
    moveCursor: vi.fn(),
    toggleSelected: vi.fn(),
    clearSelected: vi.fn(),
    handleFlush: vi.fn(() => null),
    setFocused: vi.fn(),
    handleToggleTodo: vi.fn(),
    handleSlashCommand: vi.fn(),
    rovingEditor: { editor: null, mount: vi.fn() },
    datePickerCursorPos: { current: undefined },
    setDatePickerMode: vi.fn(),
    setDatePickerOpen: vi.fn(),
    zoomedBlockId: null,
    zoomToRoot: vi.fn(),
    zoomIn: vi.fn(),
    ...rest,
  }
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
  // Clear the last-interacted-tree registry between tests so a
  // marker from a prior test can't leak into the tie-break assertions.
  __resetLastInteractedTreeForTests()
})

describe('useBlockTreeKeyboardShortcuts', () => {
  describe('Collapse toggle (Mod+.)', () => {
    it('calls toggleCollapse when Ctrl+. is pressed and block has children', () => {
      const opts = makeOptions()
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: '.', ctrlKey: true })

      expect(opts.toggleCollapse).toHaveBeenCalledWith('BLOCK_1')
    })

    it('does not call toggleCollapse when block has no children', () => {
      const opts = makeOptions({ foldableSet: new Set() })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: '.', ctrlKey: true })

      expect(opts.toggleCollapse).not.toHaveBeenCalled()
    })

    it('does not call toggleCollapse when no block is focused', () => {
      const opts = makeOptions({ focusedBlockId: null })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: '.', ctrlKey: true })

      expect(opts.toggleCollapse).not.toHaveBeenCalled()
    })
  })

  describe('Multi-selection (Ctrl+A)', () => {
    it('selects the full page scope at the page root', () => {
      const opts = makeOptions({
        focusedBlockId: null,
        zoomedBlockId: null,
        selectAllIds: ['ROOT_1', 'ROOT_2', 'ROOT_3'],
      })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'a', ctrlKey: true })

      expect(opts.rawSelectAll).toHaveBeenCalledWith(['ROOT_1', 'ROOT_2', 'ROOT_3'])
    })

    it('selects a nested zoom scope without including page-root siblings', () => {
      const opts = makeOptions({
        focusedBlockId: null,
        zoomedBlockId: 'NESTED_ROOT',
        selectAllIds: ['NESTED_CHILD', 'NESTED_GRANDCHILD'],
        visibleIds: ['NESTED_CHILD', 'NESTED_GRANDCHILD'],
      })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'a', metaKey: true })

      expect(opts.rawSelectAll).toHaveBeenCalledWith(['NESTED_CHILD', 'NESTED_GRANDCHILD'])
    })

    it('selects every zoom descendant beyond the 500-row mount cap', () => {
      const zoomIds = Array.from({ length: 650 }, (_, index) => `ZOOM_${index}`)
      const opts = makeOptions({
        focusedBlockId: null,
        zoomedBlockId: 'ZOOM_ROOT',
        selectAllIds: zoomIds,
        // `visibleIds` is deliberately capped: it is for range navigation,
        // never for Ctrl/Cmd+A scope.
        visibleIds: zoomIds.slice(0, 500),
      })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'a', ctrlKey: true })

      expect(opts.rawSelectAll).toHaveBeenCalledWith(zoomIds)
      expect(vi.mocked(opts.rawSelectAll).mock.calls[0]?.[0]).toHaveLength(650)
    })

    it('does not claim an event already handled by another shortcut owner', () => {
      const opts = makeOptions({ focusedBlockId: null })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))
      const event = new KeyboardEvent('keydown', {
        key: 'a',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
      event.preventDefault()

      document.dispatchEvent(event)

      expect(opts.rawSelectAll).not.toHaveBeenCalled()
    })

    it('only lets the last-interacted tree replace the global selection', () => {
      const inactiveStore = makePageStore(['INACTIVE'])
      const activeStore = makePageStore(['ACTIVE'])
      const inactive = makeOptions({
        focusedBlockId: 'INACTIVE',
        pageStore: inactiveStore,
        selectAllIds: ['INACTIVE'],
      })
      const active = makeOptions({
        focusedBlockId: 'ACTIVE',
        pageStore: activeStore,
        selectAllIds: ['ACTIVE'],
      })
      const inactiveHook = renderHook(
        (props: UseBlockTreeKeyboardShortcutsOptions) => useBlockTreeKeyboardShortcuts(props),
        { initialProps: inactive },
      )
      const activeHook = renderHook(
        (props: UseBlockTreeKeyboardShortcutsOptions) => useBlockTreeKeyboardShortcuts(props),
        { initialProps: active },
      )
      inactiveHook.rerender({ ...inactive, focusedBlockId: null })
      activeHook.rerender({ ...active, focusedBlockId: null })

      fireEvent.keyDown(document, { key: 'a', ctrlKey: true })

      expect(inactive.rawSelectAll).not.toHaveBeenCalled()
      expect(active.rawSelectAll).toHaveBeenCalledWith(['ACTIVE'])
    })

    it('does not select all when a block is focused', () => {
      const opts = makeOptions({ focusedBlockId: 'BLOCK_1' })
      useBlockStore.setState({ focusedBlockId: 'BLOCK_1' })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'a', ctrlKey: true })

      expect(opts.rawSelectAll).not.toHaveBeenCalled()
    })

    it("does not select all while another tree's block is focused", () => {
      // BlockTree hands this hook only the focus it owns, so the global
      // focus must come from the store.
      const opts = makeOptions({ focusedBlockId: null })
      useBlockStore.setState({ focusedBlockId: 'OTHER_TREE_BLOCK' })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'a', ctrlKey: true })

      expect(opts.rawSelectAll).not.toHaveBeenCalled()
    })

    it('leaves Ctrl+A to a text field that has focus', () => {
      const opts = makeOptions({ focusedBlockId: null })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))
      const input = document.createElement('input')
      document.body.append(input)

      const notCancelled = fireEvent.keyDown(input, { key: 'a', ctrlKey: true })
      input.remove()

      expect(opts.rawSelectAll).not.toHaveBeenCalled()
      expect(notCancelled).toBe(true)
    })
  })

  describe('Escape clears selection', () => {
    it('calls clearSelected when Escape is pressed with active selection', () => {
      const opts = makeOptions({
        focusedBlockId: null,
        selectedBlockIds: ['BLOCK_1'],
      })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'Escape' })

      expect(opts.clearSelected).toHaveBeenCalledTimes(1)
    })

    it('#5859 — clears a selection held by blocks no mounted tree owns and passes the Escape on', () => {
      const opts = makeOptions({ focusedBlockId: null, selectedBlockIds: ['STALE_DAY_BLOCK'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      const notCancelled = fireEvent.keyDown(document, { key: 'Escape' })

      expect(opts.clearSelected).toHaveBeenCalledTimes(1)
      expect(notCancelled).toBe(true)
    })

    it('#5859 — spends the Escape on a cursor another mounted tree shows', () => {
      mountedStores.push(makePageStore(['OTHER_DAY_BLOCK']))
      const opts = makeOptions({ focusedBlockId: null, selectedBlockIds: ['OTHER_DAY_BLOCK'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      const notCancelled = fireEvent.keyDown(document, { key: 'Escape' })

      expect(opts.clearSelected).toHaveBeenCalledTimes(1)
      expect(notCancelled).toBe(false)
    })

    it('does not clear selection when no blocks are selected', () => {
      const opts = makeOptions({ focusedBlockId: null, selectedBlockIds: [] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'Escape' })

      expect(opts.clearSelected).not.toHaveBeenCalled()
    })

    it('#5734 — clears a cursor left on a block toggled out of the selection', () => {
      const opts = makeOptions({ focusedBlockId: null, selectedBlockIds: [] })
      useBlockStore.setState({ selectionFocusId: 'BLOCK_2' })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'Escape' })

      expect(opts.clearSelected).toHaveBeenCalledTimes(1)
    })
  })

  describe('Keyboard range-select (#922 — Shift+Arrow)', () => {
    /** Three owned, visible blocks; a single block pre-selected as the anchor. */
    function selectOpts(overrides: OptionOverrides = {}) {
      return makeOptions({
        focusedBlockId: null,
        pageStore: makePageStore(['B1', 'B2', 'B3']),
        selectedBlockIds: ['B1'],
        selectAllIds: ['B1', 'B2', 'B3'],
        visibleIds: ['B1', 'B2', 'B3'],
        ...overrides,
      })
    }

    it('Shift+ArrowDown extends the selection down through the visible list', () => {
      const opts = selectOpts()
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      const e = new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      })
      document.dispatchEvent(e)

      expect(opts.extendSelection).toHaveBeenCalledWith('down', ['B1', 'B2', 'B3'])
      expect(e.defaultPrevented).toBe(true)
    })

    it('Shift+ArrowUp extends the selection up (shrink/grow handled by the store)', () => {
      const opts = selectOpts({ selectedBlockIds: ['B3'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      const e = new KeyboardEvent('keydown', {
        key: 'ArrowUp',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      })
      document.dispatchEvent(e)

      expect(opts.extendSelection).toHaveBeenCalledWith('up', ['B1', 'B2', 'B3'])
      expect(e.defaultPrevented).toBe(true)
    })

    it('does nothing when an editor is focused (browser owns Shift+Arrow)', () => {
      const opts = selectOpts({ focusedBlockId: 'B1' })
      useBlockStore.setState({ focusedBlockId: 'B1' })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      const e = new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      })
      document.dispatchEvent(e)

      expect(opts.extendSelection).not.toHaveBeenCalled()
      expect(e.defaultPrevented).toBe(false)
    })

    it('does nothing with no active selection (no anchor to extend from)', () => {
      const opts = selectOpts({ selectedBlockIds: [] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'ArrowDown', shiftKey: true })

      expect(opts.extendSelection).not.toHaveBeenCalled()
    })

    it('ignores a bare ArrowDown without Shift', () => {
      const opts = selectOpts()
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'ArrowDown' })

      expect(opts.extendSelection).not.toHaveBeenCalled()
    })

    it('ignores Shift+Arrow with an extra modifier (Ctrl/Meta/Alt)', () => {
      const opts = selectOpts()
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'ArrowDown', shiftKey: true, ctrlKey: true })
      fireEvent.keyDown(document, { key: 'ArrowDown', shiftKey: true, metaKey: true })
      fireEvent.keyDown(document, { key: 'ArrowDown', shiftKey: true, altKey: true })

      expect(opts.extendSelection).not.toHaveBeenCalled()
    })

    it('#713 — the anchor is the last id of the GLOBAL selection, not of this tree', () => {
      // This tree owns B1, but the anchor is another tree's block.
      const opts = selectOpts({ selectedBlockIds: ['B1', 'OTHER'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'ArrowDown', shiftKey: true })

      expect(opts.extendSelection).not.toHaveBeenCalled()
    })

    it('#713 — only the tree owning the anchoring selection acts (no double-extend)', () => {
      // Selection lives in another store; this tree does NOT own 'OTHER'.
      const opts = selectOpts({ selectedBlockIds: ['OTHER'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      const e = new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      })
      document.dispatchEvent(e)

      expect(opts.extendSelection).not.toHaveBeenCalled()
      // Non-owning tree must not swallow the chord.
      expect(e.defaultPrevented).toBe(false)
    })

    it('#5734 — the cursor, not the last selected block, decides which tree extends', () => {
      const opts = selectOpts({ selectedBlockIds: ['OTHER'] })
      useBlockStore.setState({ selectionFocusId: 'B2' })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'ArrowDown', shiftKey: true })

      expect(opts.extendSelection).toHaveBeenCalledWith('down', ['B1', 'B2', 'B3'])
    })
  })

  describe('Block-select cursor (#1733, #5734 — Ctrl+Space, Ctrl+Arrow)', () => {
    /** Three owned, visible blocks; a single block pre-selected as the anchor. */
    function selectOpts(overrides: OptionOverrides = {}) {
      return makeOptions({
        focusedBlockId: null,
        pageStore: makePageStore(['B1', 'B2', 'B3']),
        selectedBlockIds: ['B1'],
        selectAllIds: ['B1', 'B2', 'B3'],
        visibleIds: ['B1', 'B2', 'B3'],
        ...overrides,
      })
    }

    const press = (init: KeyboardEventInit): KeyboardEvent => {
      const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      document.dispatchEvent(e)
      return e
    }

    // The chords act only while focus is in a row of the tree, so the rows are in the
    // document and focus starts on the first.
    const rowsInDocument: HTMLElement[] = []
    function addRow(id: string): HTMLElement {
      const li = document.createElement('li')
      li.dataset['blockId'] = id
      li.tabIndex = -1
      document.body.append(li)
      rowsInDocument.push(li)
      return li
    }
    beforeEach(() => {
      addRow('B1').focus()
    })
    afterEach(() => {
      for (const el of rowsInDocument.splice(0)) el.remove()
    })

    it('Ctrl+Space toggles the cursor block, not the last selected one', () => {
      const opts = selectOpts({ selectedBlockIds: ['B1', 'B2'] })
      useBlockStore.setState({ selectionFocusId: 'B3' })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      const e = press({ key: ' ', ctrlKey: true })

      expect(opts.toggleSelected).toHaveBeenCalledWith('B3')
      expect(e.defaultPrevented).toBe(true)
    })

    it('with no cursor placed, Ctrl+Space toggles the last selected block', () => {
      const opts = selectOpts({ selectedBlockIds: ['B1', 'B2'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      press({ key: ' ', ctrlKey: true })

      expect(opts.toggleSelected).toHaveBeenCalledWith('B2')
    })

    it('Ctrl+Space re-adds a cursor block toggled out of an emptied selection', () => {
      const opts = selectOpts({ selectedBlockIds: [] })
      useBlockStore.setState({ selectionFocusId: 'B2' })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      press({ key: ' ', ctrlKey: true })

      expect(opts.toggleSelected).toHaveBeenCalledWith('B2')
    })

    it('Ctrl+ArrowDown / Ctrl+ArrowUp move the cursor through the visible list', () => {
      const opts = selectOpts()
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      const down = press({ key: 'ArrowDown', ctrlKey: true })
      const up = press({ key: 'ArrowUp', ctrlKey: true })

      expect(opts.moveCursor).toHaveBeenNthCalledWith(1, 'down', ['B1', 'B2', 'B3'])
      expect(opts.moveCursor).toHaveBeenNthCalledWith(2, 'up', ['B1', 'B2', 'B3'])
      expect(down.defaultPrevented).toBe(true)
      expect(up.defaultPrevented).toBe(true)
      expect(opts.toggleSelected).not.toHaveBeenCalled()
      expect(opts.extendSelection).not.toHaveBeenCalled()
    })

    it('leaves the block-move chord and bare arrows alone', () => {
      const opts = selectOpts()
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      press({ key: 'ArrowDown', ctrlKey: true, shiftKey: true })
      press({ key: 'ArrowDown' })

      expect(opts.moveCursor).not.toHaveBeenCalled()
    })

    it('drives the real store: the cursor moves without selecting, Ctrl+Space adds and removes it', () => {
      const { moveCursor, toggleSelected } = useBlockStore.getState()
      const opts = selectOpts({ moveCursor, toggleSelected })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      press({ key: 'ArrowDown', ctrlKey: true })
      press({ key: 'ArrowDown', ctrlKey: true })
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['B1'])
      expect(useBlockStore.getState().selectionFocusId).toBe('B3')

      press({ key: ' ', ctrlKey: true })
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['B1', 'B3'])

      press({ key: ' ', ctrlKey: true })
      expect(useBlockStore.getState().selectedBlockIds).toEqual(['B1'])
    })

    describe('acts only while focus is in this tree’s rows', () => {
      const chords = () => ({
        space: press({ key: ' ', ctrlKey: true }),
        down: press({ key: 'ArrowDown', ctrlKey: true }),
      })

      function realStoreOpts() {
        const { moveCursor, toggleSelected } = useBlockStore.getState()
        return selectOpts({ moveCursor, toggleSelected })
      }

      it('stands down, leaving the keys alone, with focus on a control outside the rows', () => {
        const toolbarButton = document.createElement('button')
        document.body.append(toolbarButton)
        onTestFinished(() => toolbarButton.remove())
        toolbarButton.focus()
        const opts = realStoreOpts()
        renderHook(() => useBlockTreeKeyboardShortcuts(opts))

        const { space, down } = chords()

        expect(useBlockStore.getState().selectedBlockIds).toEqual(['B1'])
        expect(useBlockStore.getState().selectionFocusId).toBeNull()
        expect(space.defaultPrevented).toBe(false)
        expect(down.defaultPrevented).toBe(false)
      })

      it('stands down with focus on the page', () => {
        ;(document.activeElement as HTMLElement).blur()
        expect(document.activeElement).toBe(document.body)
        const opts = realStoreOpts()
        renderHook(() => useBlockTreeKeyboardShortcuts(opts))

        const { space, down } = chords()

        expect(useBlockStore.getState().selectedBlockIds).toEqual(['B1'])
        expect(useBlockStore.getState().selectionFocusId).toBeNull()
        expect(space.defaultPrevented).toBe(false)
        expect(down.defaultPrevented).toBe(false)
      })

      it('stands down with focus in a row this tree does not own', () => {
        addRow('OTHER_TREE_ROW').focus()
        const opts = realStoreOpts()
        renderHook(() => useBlockTreeKeyboardShortcuts(opts))

        const { space, down } = chords()

        expect(useBlockStore.getState().selectedBlockIds).toEqual(['B1'])
        expect(useBlockStore.getState().selectionFocusId).toBeNull()
        expect(space.defaultPrevented).toBe(false)
        expect(down.defaultPrevented).toBe(false)
      })

      it('acts with focus on the cursor row', () => {
        const opts = realStoreOpts()
        renderHook(() => useBlockTreeKeyboardShortcuts(opts))

        const { space, down } = chords()

        // Space removed B1 and the cursor stayed; ArrowDown then moved it.
        expect(useBlockStore.getState().selectedBlockIds).toEqual([])
        expect(useBlockStore.getState().selectionFocusId).toBe('B2')
        expect(space.defaultPrevented).toBe(true)
        expect(down.defaultPrevented).toBe(true)
      })

      it('acts with focus on a control inside a row', () => {
        const handle = document.createElement('button')
        rowsInDocument[0]?.append(handle)
        handle.focus()
        const opts = realStoreOpts()
        renderHook(() => useBlockTreeKeyboardShortcuts(opts))

        press({ key: 'ArrowDown', ctrlKey: true })

        expect(useBlockStore.getState().selectionFocusId).toBe('B2')
      })
    })

    it('Ctrl+Space does not select a cursor block this tree no longer renders', () => {
      const { toggleSelected } = useBlockStore.getState()
      // B3 is this tree's own block, which a collapse has hidden.
      const opts = selectOpts({ visibleIds: ['B1', 'B2'], toggleSelected })
      useBlockStore.setState({ selectionFocusId: 'B3' })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      const e = press({ key: ' ', ctrlKey: true })

      expect(useBlockStore.getState().selectedBlockIds).toEqual(['B1'])
      expect(e.defaultPrevented).toBe(false)
    })

    it('Ctrl+Arrow does nothing while editing, with or without a cursor', () => {
      addRow('B2')
      const editing = selectOpts({ focusedBlockId: 'B1' })
      useBlockStore.setState({ focusedBlockId: 'B1' })
      const { unmount } = renderHook(() => useBlockTreeKeyboardShortcuts(editing))
      const withCursor = press({ key: 'ArrowDown', ctrlKey: true })
      unmount()

      const editingNoCursor = selectOpts({ focusedBlockId: 'B1', selectedBlockIds: [] })
      useBlockStore.setState({ focusedBlockId: 'B1' })
      renderHook(() => useBlockTreeKeyboardShortcuts(editingNoCursor))
      const noCursor = press({ key: 'ArrowDown', ctrlKey: true })

      expect(editing.moveCursor).not.toHaveBeenCalled()
      expect(editingNoCursor.moveCursor).not.toHaveBeenCalled()
      expect(useBlockStore.getState().selectionFocusId).toBeNull()
      expect(withCursor.defaultPrevented).toBe(false)
      expect(noCursor.defaultPrevented).toBe(false)
    })

    it('#6537 — with no cursor, Ctrl+ArrowDown / Ctrl+ArrowUp put it on the first / last row', () => {
      addRow('B2')
      addRow('B3')
      const idle = selectOpts({ selectedBlockIds: [] })
      renderHook(() => useBlockTreeKeyboardShortcuts(idle))

      const down = press({ key: 'ArrowDown', ctrlKey: true })
      const afterDown = useBlockStore.getState().selectionFocusId
      useBlockStore.setState({ selectionFocusId: null })
      const up = press({ key: 'ArrowUp', ctrlKey: true })

      expect(afterDown).toBe('B1')
      expect(useBlockStore.getState().selectionFocusId).toBe('B3')
      expect(useBlockStore.getState().selectedBlockIds).toEqual([])
      expect(idle.moveCursor).not.toHaveBeenCalled()
      expect(down.defaultPrevented).toBe(true)
      expect(up.defaultPrevented).toBe(true)
    })

    it('#713 — Ctrl+Arrow moves only the cursor of the tree that owns it', () => {
      const opts = selectOpts({ selectedBlockIds: ['OTHER'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      const e = press({ key: 'ArrowDown', ctrlKey: true })

      expect(opts.moveCursor).not.toHaveBeenCalled()
      expect(e.defaultPrevented).toBe(false)
    })

    it('does nothing when an editor is focused', () => {
      const opts = selectOpts({ focusedBlockId: 'B1' })
      useBlockStore.setState({ focusedBlockId: 'B1' })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      const e = new KeyboardEvent('keydown', {
        key: ' ',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
      document.dispatchEvent(e)

      expect(opts.toggleSelected).not.toHaveBeenCalled()
      expect(e.defaultPrevented).toBe(false)
    })

    it('does nothing with no selection and no cursor', () => {
      const opts = selectOpts({ selectedBlockIds: [] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: ' ', ctrlKey: true })

      expect(opts.toggleSelected).not.toHaveBeenCalled()
    })

    it('ignores a bare Space without Ctrl', () => {
      const opts = selectOpts()
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: ' ' })

      expect(opts.toggleSelected).not.toHaveBeenCalled()
    })

    it('#713 — toggles nothing when the GLOBAL cursor is in another tree', () => {
      const opts = selectOpts({ selectedBlockIds: ['B1', 'OTHER'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: ' ', ctrlKey: true })

      expect(opts.toggleSelected).not.toHaveBeenCalled()
    })

    it('#713 — only the tree owning the cursor acts (no double-toggle)', () => {
      const opts = selectOpts({ selectedBlockIds: ['OTHER'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      const e = new KeyboardEvent('keydown', {
        key: ' ',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
      document.dispatchEvent(e)

      expect(opts.toggleSelected).not.toHaveBeenCalled()
      expect(e.defaultPrevented).toBe(false)
    })
  })

  describe('Block cut/copy/paste (#913)', () => {
    /** Two top-level blocks + one child, owned by this store. */
    function clipboardOpts(overrides: OptionOverrides = {}) {
      const pageStore = makePageStore([
        { id: 'A', depth: 0, parent_id: 'PAGE_1', content: 'alpha' },
        { id: 'A1', depth: 1, parent_id: 'A', content: 'alpha-child' },
        { id: 'B', depth: 0, parent_id: 'PAGE_1', content: 'beta' },
      ])
      return {
        opts: makeOptions({ pageStore, focusedBlockId: null, ...overrides }),
        pageStore,
      }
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

    it('Ctrl+C writes the backend render of the selection with its subtrees', async () => {
      const requests = stubSource()
      const { opts } = clipboardOpts({ selectedBlockIds: ['A', 'B'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'c', ctrlKey: true })

      await waitFor(() => expect(mockWriteText).toHaveBeenCalledWith(SOURCE))
      expect(requests).toEqual([{ blockIds: ['A', 'B'], withChildren: true }])
    })

    it('Ctrl+C sends only the selection roots (a selected child travels with its parent)', async () => {
      const requests = stubSource('- alpha\n  - alpha-child\n')
      const { opts } = clipboardOpts({ selectedBlockIds: ['A1', 'A'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'c', ctrlKey: true })

      await waitFor(() => expect(mockWriteText).toHaveBeenCalledTimes(1))
      expect(requests).toEqual([{ blockIds: ['A'], withChildren: true }])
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
      const { opts, pageStore } = clipboardOpts({ selectedBlockIds: ['A', 'A1', 'B'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'x', ctrlKey: true })
      await waitFor(() => expect(mockWriteText).toHaveBeenCalledWith(SOURCE))
      expect(pageStore.__removeMany).not.toHaveBeenCalled()

      finishWrite()
      // Only the roots A and B are copied and removed, in one batch (A1 cascades with A).
      await waitFor(() => expect(pageStore.__removeMany).toHaveBeenCalledTimes(1))
      expect(requests).toEqual([{ blockIds: ['A', 'B'], withChildren: true }])
      expect(pageStore.__removeMany.mock.calls).toEqual([[['A', 'B']]])
      expect(opts.clearSelected).toHaveBeenCalledTimes(1)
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
      const opts = makeOptions({
        pageStore,
        focusedBlockId: null,
        selectedBlockIds: ['A', 'A1', 'B'],
      })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'x', ctrlKey: true })

      await waitFor(() => expect(pageStore.getState().blocks).toEqual([]))
      expect(batches).toEqual([['A', 'B']])
      expect(singles).toEqual([])
    })

    it('Ctrl+X says how many roots it could not delete', async () => {
      stubSource()
      const { opts, pageStore } = clipboardOpts({ selectedBlockIds: ['A', 'B'] })
      pageStore.__removeMany.mockResolvedValue({ failed: ['B'], affectedPageIds: [], opRefs: [] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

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
      const { opts, pageStore } = clipboardOpts({ selectedBlockIds: ['A', 'B'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'x', ctrlKey: true })

      // The failure surfaces as a toast…
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('palette.copyFailed')))
      expect(mockWriteText).toHaveBeenCalledWith(SOURCE)
      // …and the cut is aborted: blocks intact, selection kept.
      expect(pageStore.__removeMany).not.toHaveBeenCalled()
      expect(opts.clearSelected).not.toHaveBeenCalled()
    })

    it('Ctrl+X does NOT write or remove when the backend render fails', async () => {
      stubSource(new Error('pool closed'))
      const { opts, pageStore } = clipboardOpts({ selectedBlockIds: ['A'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'x', ctrlKey: true })

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('palette.copyFailed')))
      expect(mockWriteText).not.toHaveBeenCalled()
      expect(pageStore.__removeMany).not.toHaveBeenCalled()
    })

    it('Ctrl+X removes nothing when the render is empty (nothing to copy)', async () => {
      const requests = stubSource('')
      const { opts, pageStore } = clipboardOpts({ selectedBlockIds: ['A'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'x', ctrlKey: true })

      await waitFor(() => expect(requests).toHaveLength(1))
      await Promise.resolve()
      expect(mockWriteText).not.toHaveBeenCalled()
      expect(pageStore.__removeMany).not.toHaveBeenCalled()
      expect(toast.error).not.toHaveBeenCalled()
    })

    it('Ctrl+C surfaces a toast when the clipboard write fails', async () => {
      stubSource()
      mockWriteText.mockRejectedValue(new Error('denied'))
      const { opts } = clipboardOpts({ selectedBlockIds: ['A'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'c', ctrlKey: true })

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('palette.copyFailed')))
    })

    it('Ctrl+V surfaces a toast when the clipboard read fails', async () => {
      mockReadText.mockRejectedValue(new Error('denied'))
      const { opts, pageStore } = clipboardOpts({ selectedBlockIds: ['A'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'v', ctrlKey: true })

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('error.pasteBlocksFailed')))
      expect(pageStore.__pasteBlocks).not.toHaveBeenCalled()
    })

    it('Ctrl+V reads the clipboard and pastes its text after the last selected block', async () => {
      mockReadText.mockResolvedValue('- pasted\n  - nested')
      const { opts, pageStore } = clipboardOpts({ selectedBlockIds: ['A', 'B'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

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

    it('does not copy/cut when no blocks are selected', () => {
      const { opts } = clipboardOpts({ selectedBlockIds: [] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'c', ctrlKey: true })
      fireEvent.keyDown(document, { key: 'x', ctrlKey: true })

      expect(mockedInvoke).not.toHaveBeenCalled()
      expect(mockWriteText).not.toHaveBeenCalled()
    })

    it('does not fire when a block is focused (editor active — browser owns the chord)', async () => {
      const { opts, pageStore } = clipboardOpts({
        selectedBlockIds: ['A'],
        focusedBlockId: 'A',
      })
      useBlockStore.setState({ focusedBlockId: 'A' })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'c', ctrlKey: true })
      fireEvent.keyDown(document, { key: 'x', ctrlKey: true })
      fireEvent.keyDown(document, { key: 'v', ctrlKey: true })
      await Promise.resolve()

      expect(mockedInvoke).not.toHaveBeenCalled()
      expect(mockWriteText).not.toHaveBeenCalled()
      expect(mockReadText).not.toHaveBeenCalled()
      expect(pageStore.__pasteBlocks).not.toHaveBeenCalled()
    })

    describe('a selection across two mounted day trees', () => {
      /**
       * Day 1 holds D1, day 2 holds D2, rendered in that order, both mounted
       * with this hook. The selection is [D1, D2], so day 2 holds the anchor.
       */
      function twoDays() {
        const day1 = makePageStore([{ id: 'D1', depth: 0, parent_id: 'DAY_1', content: 'one' }])
        const day2 = makePageStore([{ id: 'D2', depth: 0, parent_id: 'DAY_2', content: 'two' }])
        mountedStores.push(day1, day2)
        const rows = document.createElement('div')
        rows.innerHTML = '<div data-block-id="D1"></div><div data-block-id="D2"></div>'
        document.body.append(rows)
        onTestFinished(() => rows.remove())
        const opts1 = makeOptions({ pageStore: day1, focusedBlockId: null })
        const opts2 = makeOptions({ pageStore: day2, focusedBlockId: null })
        useBlockStore.setState({ selectedBlockIds: ['D1', 'D2'] })
        renderHook(() => useBlockTreeKeyboardShortcuts(opts1))
        renderHook(() => useBlockTreeKeyboardShortcuts(opts2))
        return { day1, day2, opts1, opts2 }
      }

      /** `get_blocks_source` renders each id as a plain block, recording each request. */
      function stubPerPageSource() {
        const requests: unknown[] = []
        stubInvoke(mockedInvoke, {
          get_blocks_source: (args) => {
            requests.push(args)
            return (args as { blockIds: string[] }).blockIds.map((id) => `${id}\n`).join('\n')
          },
        })
        return requests
      }

      it('Ctrl+C writes both days once, in day order, a blank line between them (#6190)', async () => {
        const requests = stubPerPageSource()
        twoDays()

        fireEvent.keyDown(document, { key: 'c', ctrlKey: true })

        await waitFor(() => expect(mockWriteText).toHaveBeenCalledWith('D1\n\nD2\n'))
        expect(mockWriteText).toHaveBeenCalledTimes(1)
        expect(requests).toEqual([
          { blockIds: ['D1'], withChildren: true },
          { blockIds: ['D2'], withChildren: true },
        ])
      })

      it("Ctrl+X removes each day's roots from its own store once the write resolves", async () => {
        stubPerPageSource()
        const { day1, day2, opts1, opts2 } = twoDays()

        fireEvent.keyDown(document, { key: 'x', ctrlKey: true })

        await waitFor(() => expect(day1.__removeMany).toHaveBeenCalledWith(['D1']))
        expect(mockWriteText.mock.calls).toEqual([['D1\n\nD2\n']])
        expect(day1.__removeMany).toHaveBeenCalledTimes(1)
        expect(day2.__removeMany.mock.calls).toEqual([[['D2']]])
        expect(opts1.clearSelected).not.toHaveBeenCalled()
        expect(opts2.clearSelected).toHaveBeenCalledTimes(1)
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

    it('does not act when the selection belongs to another store (ownership gate)', () => {
      // Selected ids are NOT in this store's blocksById.
      const { opts } = clipboardOpts({ selectedBlockIds: ['OTHER_1', 'OTHER_2'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'c', ctrlKey: true })

      expect(mockedInvoke).not.toHaveBeenCalled()
      expect(mockWriteText).not.toHaveBeenCalled()
    })
  })

  describe('Unfocused Escape closes editor', () => {
    it('calls handleFlush and setFocused(null) when Escape is pressed and editor is unfocused', () => {
      const opts = makeOptions()
      // Simulate the store having a focused block but no selection
      useBlockStore.setState({ focusedBlockId: 'BLOCK_1', selectedBlockIds: [] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'Escape' })

      expect(opts.handleFlush).toHaveBeenCalled()
      expect(opts.setFocused).toHaveBeenCalledWith(null)
    })

    it('does not close editor when store has no focused block', () => {
      const opts = makeOptions()
      useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: [] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'Escape' })

      expect(opts.handleFlush).not.toHaveBeenCalled()
    })
  })

  describe('Task cycling (Ctrl+Enter)', () => {
    it('calls handleToggleTodo when Ctrl+Enter is pressed and block is focused', () => {
      const opts = makeOptions()
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'Enter', ctrlKey: true })

      expect(opts.handleToggleTodo).toHaveBeenCalledWith('BLOCK_1')
    })

    it('does not call handleToggleTodo when no block is focused', () => {
      const opts = makeOptions({ focusedBlockId: null })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'Enter', ctrlKey: true })

      expect(opts.handleToggleTodo).not.toHaveBeenCalled()
    })
  })

  describe('Date picker (Ctrl+Shift+D)', () => {
    it('opens date picker when Ctrl+Shift+D is pressed', () => {
      const opts = makeOptions()
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'D', ctrlKey: true, shiftKey: true })

      expect(opts.setDatePickerMode).toHaveBeenCalledWith('date')
      expect(opts.setDatePickerOpen).toHaveBeenCalledWith(true)
    })

    it('does not open date picker when no block is focused', () => {
      const opts = makeOptions({ focusedBlockId: null })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'D', ctrlKey: true, shiftKey: true })

      expect(opts.setDatePickerOpen).not.toHaveBeenCalled()
    })
  })

  describe('Heading shortcut (Ctrl+Alt+1-6)', () => {
    it('calls handleSlashCommand with heading level for Ctrl+Alt+1', () => {
      const opts = makeOptions()
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: '1', ctrlKey: true, altKey: true })

      expect(opts.handleSlashCommand).toHaveBeenCalledWith({ id: 'h1', label: 'Heading 1' })
    })

    it('calls handleSlashCommand with heading level for Ctrl+Alt+6', () => {
      const opts = makeOptions()
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: '6', ctrlKey: true, altKey: true })

      expect(opts.handleSlashCommand).toHaveBeenCalledWith({ id: 'h6', label: 'Heading 6' })
    })

    it('ignores Ctrl+Shift+number (reserved for priority)', () => {
      const opts = makeOptions()
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: '1', ctrlKey: true, shiftKey: true })

      expect(opts.handleSlashCommand).not.toHaveBeenCalled()
    })

    it('does not fire heading shortcut when no block is focused', () => {
      const opts = makeOptions({ focusedBlockId: null })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: '1', ctrlKey: true, altKey: true })

      expect(opts.handleSlashCommand).not.toHaveBeenCalled()
    })

    // The bare `Ctrl+1` chord used to fire the heading handler
    // whenever a block was focused, silently converting the block instead
    // of letting the (differently-scoped) `switchSpace1` global hotkey
    // handle the keystroke. `heading1`-`heading6` now live on
    // `Ctrl+Alt+1`-`Ctrl+Alt+6`, so the bare `Ctrl+1` chord must no longer
    // touch the block at all.
    it('#2679 — bare Ctrl+1 (no Alt) no longer converts the focused block to a heading', () => {
      const opts = makeOptions()
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: '1', ctrlKey: true })

      expect(opts.handleSlashCommand).not.toHaveBeenCalled()
    })
  })

  describe('Zoom out (Escape) — ', () => {
    it('calls zoomToRoot when Escape is pressed while zoomed and no editor/selection', () => {
      const opts = makeOptions({
        focusedBlockId: null,
        selectedBlockIds: [],
        zoomedBlockId: 'BLOCK_1',
      })
      useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: [] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'Escape' })

      expect(opts.zoomToRoot).toHaveBeenCalledTimes(1)
    })

    it('does not call zoomToRoot when not zoomed in', () => {
      const opts = makeOptions({
        focusedBlockId: null,
        selectedBlockIds: [],
        zoomedBlockId: null,
      })
      useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: [] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'Escape' })

      expect(opts.zoomToRoot).not.toHaveBeenCalled()
    })

    it('does not call zoomToRoot when a block is being edited', () => {
      const opts = makeOptions({
        focusedBlockId: 'BLOCK_1',
        selectedBlockIds: [],
        zoomedBlockId: 'BLOCK_1',
      })
      useBlockStore.setState({ focusedBlockId: 'BLOCK_1', selectedBlockIds: [] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'Escape' })

      expect(opts.zoomToRoot).not.toHaveBeenCalled()
    })

    it('does not call zoomToRoot when a multi-selection is active', () => {
      const opts = makeOptions({
        focusedBlockId: null,
        selectedBlockIds: ['BLOCK_1'],
        zoomedBlockId: 'BLOCK_1',
      })
      useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: ['BLOCK_1'] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'Escape' })

      expect(opts.zoomToRoot).not.toHaveBeenCalled()
    })

    it('leaves the Escape to an open popup', () => {
      const opts = makeOptions({
        focusedBlockId: null,
        selectedBlockIds: [],
        zoomedBlockId: 'BLOCK_1',
      })
      useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: [] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))
      const popup = document.createElement('div')
      popup.setAttribute('role', 'menu')
      document.body.append(popup)

      fireEvent.keyDown(document, { key: 'Escape' })
      expect(opts.zoomToRoot).not.toHaveBeenCalled()

      popup.remove()
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(opts.zoomToRoot).toHaveBeenCalledTimes(1)
    })

    it('#5734 — Escape clears a remaining cursor before zooming out, whichever listener runs first', () => {
      const opts = makeOptions({
        focusedBlockId: null,
        selectedBlockIds: [],
        zoomedBlockId: 'BLOCK_1',
      })
      useBlockStore.setState({ selectionFocusId: 'BLOCK_2' })
      const { rerender } = renderHook((o) => useBlockTreeKeyboardShortcuts(o), {
        initialProps: opts,
      })
      // A new `selectAllIds` re-registers the clear-selection listener after the zoom-out one.
      rerender({ ...opts, selectAllIds: selectAllScoped(['BLOCK_1', 'BLOCK_2']) })

      fireEvent.keyDown(document, { key: 'Escape' })

      expect(opts.zoomToRoot).not.toHaveBeenCalled()
      expect(opts.clearSelected).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['the clear-selection listener runs first', false],
      ['the zoom-out listener runs first', true],
    ])('#5859 — Escape zooms out past a cursor on a deleted block when %s', (_order, zoomFirst) => {
      const opts = makeOptions({
        focusedBlockId: null,
        selectedBlockIds: [],
        zoomedBlockId: 'BLOCK_1',
      })
      useBlockStore.setState({ selectionFocusId: 'DELETED_BLOCK' })
      const { rerender } = renderHook((o) => useBlockTreeKeyboardShortcuts(o), {
        initialProps: opts,
      })
      // A new `selectAllIds` re-registers the clear-selection listener after the zoom-out one.
      if (zoomFirst) rerender({ ...opts, selectAllIds: selectAllScoped(['BLOCK_1', 'BLOCK_2']) })

      fireEvent.keyDown(document, { key: 'Escape' })

      expect(opts.zoomToRoot).toHaveBeenCalledTimes(1)
    })

    it('#5859 — Escape clears a cursor another mounted tree shows instead of zooming out', () => {
      mountedStores.push(makePageStore(['OTHER_DAY_BLOCK']))
      const opts = makeOptions({
        focusedBlockId: null,
        selectedBlockIds: [],
        zoomedBlockId: 'BLOCK_1',
      })
      useBlockStore.setState({ selectionFocusId: 'OTHER_DAY_BLOCK' })
      const { rerender } = renderHook((o) => useBlockTreeKeyboardShortcuts(o), {
        initialProps: opts,
      })
      rerender({ ...opts, selectAllIds: selectAllScoped(['BLOCK_1', 'BLOCK_2']) })

      fireEvent.keyDown(document, { key: 'Escape' })

      expect(opts.zoomToRoot).not.toHaveBeenCalled()
      expect(opts.clearSelected).toHaveBeenCalledTimes(1)
    })

    it('does not call zoomToRoot when a different key is pressed', () => {
      const opts = makeOptions({
        focusedBlockId: null,
        selectedBlockIds: [],
        zoomedBlockId: 'BLOCK_1',
      })
      useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: [] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'Enter' })
      fireEvent.keyDown(document, { key: 'z', ctrlKey: true })

      expect(opts.zoomToRoot).not.toHaveBeenCalled()
    })

    it('#774 — only the last-interacted zoomed tree claims Escape (not mount-order-first)', () => {
      // Two zoomed trees mounted; tree1 mounts FIRST (its keydown listener
      // would win the old defaultPrevented race). The user last interacted
      // with tree2 (focus was in tree2). Escape must zoom out tree2 only.
      const tree1Store = makePageStore(['T1_BLOCK'])
      const tree2Store = makePageStore(['T2_BLOCK'])

      const tree1 = makeOptions({
        focusedBlockId: null,
        selectedBlockIds: [],
        zoomedBlockId: 'T1_BLOCK',
        pageStore: tree1Store,
        zoomToRoot: vi.fn(),
      })
      const tree2 = makeOptions({
        focusedBlockId: null,
        selectedBlockIds: [],
        zoomedBlockId: 'T2_BLOCK',
        pageStore: tree2Store,
        zoomToRoot: vi.fn(),
      })

      // Mount tree1 first (earliest mount → first keydown listener).
      renderHook(() => useBlockTreeKeyboardShortcuts(tree1))
      // Mount tree2, and simulate the user interacting with it: its store
      // owns the focused block, which marks tree2 as last-interacted via the
      // ownership effect. Then re-render with focus cleared (Escape requires
      // no focus) — the last-interacted marker persists.
      const tree2Focused: UseBlockTreeKeyboardShortcutsOptions = {
        ...tree2,
        focusedBlockId: 'T2_BLOCK',
      }
      const { rerender } = renderHook(
        (props: UseBlockTreeKeyboardShortcutsOptions) => useBlockTreeKeyboardShortcuts(props),
        { initialProps: tree2Focused },
      )
      useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: [] })
      rerender({ ...tree2, focusedBlockId: null })

      fireEvent.keyDown(document, { key: 'Escape' })

      // Tie-break: tree2 (last-interacted) zooms out; tree1 (mounted first)
      // does NOT — the old mount-order race is fixed.
      expect(tree2.zoomToRoot).toHaveBeenCalledTimes(1)
      expect(tree1.zoomToRoot).not.toHaveBeenCalled()
    })

    it('#774 — a lone zoomed tree handles Escape even with no prior interaction (fail-open)', () => {
      // Single PageEditor, no interaction recorded yet → isLastInteractedTree
      // returns true so the common case still works without a prior focus.
      const opts = makeOptions({
        focusedBlockId: null,
        selectedBlockIds: [],
        zoomedBlockId: 'BLOCK_1',
      })
      useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: [] })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: 'Escape' })

      expect(opts.zoomToRoot).toHaveBeenCalledTimes(1)
    })
  })

  describe('Zoom in (Alt+.) — D1 (#217)', () => {
    it('calls zoomIn for the focused parent block when Alt+. is pressed', () => {
      const opts = makeOptions({ focusedBlockId: 'BLOCK_1', foldableSet: new Set(['BLOCK_1']) })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: '.', altKey: true })

      expect(opts.zoomIn).toHaveBeenCalledWith('BLOCK_1')
      // Flushes + clears focus before navigating, like the other zoom paths.
      expect(opts.handleFlush).toHaveBeenCalled()
      expect(opts.setFocused).toHaveBeenCalledWith(null)
    })

    it('#922 — zooms into a LEAF (childless) block too — the gate is gone', () => {
      // Previously childless blocks were rejected; #922 drops that gate so any
      // block can be zoomed (BlockTree seeds a first child under the leaf).
      const opts = makeOptions({ focusedBlockId: 'BLOCK_1', foldableSet: new Set() })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: '.', altKey: true })

      expect(opts.zoomIn).toHaveBeenCalledWith('BLOCK_1')
      expect(opts.handleFlush).toHaveBeenCalled()
      expect(opts.setFocused).toHaveBeenCalledWith(null)
    })

    it('does not zoom in when no block is focused', () => {
      const opts = makeOptions({ focusedBlockId: null })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: '.', altKey: true })

      expect(opts.zoomIn).not.toHaveBeenCalled()
    })

    it('does not zoom in on a bare Ctrl+. (collapse) without Alt', () => {
      const opts = makeOptions({ focusedBlockId: 'BLOCK_1', foldableSet: new Set(['BLOCK_1']) })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      fireEvent.keyDown(document, { key: '.', ctrlKey: true })

      expect(opts.zoomIn).not.toHaveBeenCalled()
    })
  })

  // Journal week/month mount one BlockTree (and one copy of these
  // document listeners) per day, all sharing the global focusedBlockId.
  // Only the tree whose page store owns the focused block may act, and a
  // non-handling tree must not swallow the chord via preventDefault.
  describe('#713 — multi-tree ownership gating', () => {
    /** Two trees with distinct page stores; the global focus is in tree A. */
    function renderTwoTrees() {
      const treeA = makeOptions({
        focusedBlockId: 'BLOCK_A',
        pageStore: makePageStore(['BLOCK_A']),
        foldableSet: new Set(['BLOCK_A']),
      })
      const treeB = makeOptions({
        focusedBlockId: 'BLOCK_A', // global focus — foreign to tree B's store
        pageStore: makePageStore(['BLOCK_B']),
        foldableSet: new Set(['BLOCK_B']),
      })
      renderHook(() => useBlockTreeKeyboardShortcuts(treeA))
      renderHook(() => useBlockTreeKeyboardShortcuts(treeB))
      return { treeA, treeB }
    }

    function dispatchKey(init: KeyboardEventInit): KeyboardEvent {
      const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      document.dispatchEvent(e)
      return e
    }

    it('Ctrl+Enter cycles the todo exactly once, in the owning tree only', () => {
      const { treeA, treeB } = renderTwoTrees()

      const e = dispatchKey({ key: 'Enter', ctrlKey: true })

      expect(treeA.handleToggleTodo).toHaveBeenCalledTimes(1)
      expect(treeA.handleToggleTodo).toHaveBeenCalledWith('BLOCK_A')
      expect(treeB.handleToggleTodo).not.toHaveBeenCalled()
      expect(e.defaultPrevented).toBe(true)
    })

    it('Mod+. collapses exactly once, in the owning tree only', () => {
      const { treeA, treeB } = renderTwoTrees()

      const e = dispatchKey({ key: '.', ctrlKey: true })

      expect(treeA.toggleCollapse).toHaveBeenCalledTimes(1)
      expect(treeA.toggleCollapse).toHaveBeenCalledWith('BLOCK_A')
      expect(treeB.toggleCollapse).not.toHaveBeenCalled()
      expect(e.defaultPrevented).toBe(true)
    })

    it('date-picker chord opens exactly one picker, in the owning tree only', () => {
      const { treeA, treeB } = renderTwoTrees()

      dispatchKey({ key: 'D', ctrlKey: true, shiftKey: true })

      expect(treeA.setDatePickerOpen).toHaveBeenCalledTimes(1)
      expect(treeA.setDatePickerOpen).toHaveBeenCalledWith(true)
      expect(treeB.setDatePickerOpen).not.toHaveBeenCalled()
    })

    it('heading chord routes to the owning tree only', () => {
      const { treeA, treeB } = renderTwoTrees()

      dispatchKey({ key: '1', ctrlKey: true, altKey: true })

      expect(treeA.handleSlashCommand).toHaveBeenCalledTimes(1)
      expect(treeA.handleSlashCommand).toHaveBeenCalledWith({ id: 'h1', label: 'Heading 1' })
      expect(treeB.handleSlashCommand).not.toHaveBeenCalled()
    })

    it('Alt+. zooms in exactly once, in the owning tree only', () => {
      const { treeA, treeB } = renderTwoTrees()

      dispatchKey({ key: '.', altKey: true })

      expect(treeA.zoomIn).toHaveBeenCalledTimes(1)
      expect(treeA.zoomIn).toHaveBeenCalledWith('BLOCK_A')
      expect(treeB.zoomIn).not.toHaveBeenCalled()
      expect(treeB.handleFlush).not.toHaveBeenCalled()
    })

    it('unfocused Escape flushes only the owning tree', () => {
      useBlockStore.setState({ focusedBlockId: 'BLOCK_A', selectedBlockIds: [] })
      const { treeA, treeB } = renderTwoTrees()

      fireEvent.keyDown(document, { key: 'Escape' })

      expect(treeA.handleFlush).toHaveBeenCalledTimes(1)
      expect(treeA.setFocused).toHaveBeenCalledWith(null)
      expect(treeB.handleFlush).not.toHaveBeenCalled()
      expect(treeB.setFocused).not.toHaveBeenCalled()
    })

    it('a non-owning tree alone performs zero side effects and never preventDefaults', () => {
      const opts = makeOptions({
        focusedBlockId: 'BLOCK_A', // foreign — not in this tree's store
        pageStore: makePageStore(['BLOCK_B']),
        foldableSet: new Set(['BLOCK_B']),
      })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      const events = [
        dispatchKey({ key: 'Enter', ctrlKey: true }),
        dispatchKey({ key: '.', ctrlKey: true }),
        dispatchKey({ key: '.', altKey: true }),
        dispatchKey({ key: 'D', ctrlKey: true, shiftKey: true }),
        dispatchKey({ key: '1', ctrlKey: true, altKey: true }),
      ]

      expect(opts.handleToggleTodo).not.toHaveBeenCalled()
      expect(opts.toggleCollapse).not.toHaveBeenCalled()
      expect(opts.zoomIn).not.toHaveBeenCalled()
      expect(opts.setDatePickerOpen).not.toHaveBeenCalled()
      expect(opts.handleSlashCommand).not.toHaveBeenCalled()
      for (const e of events) expect(e.defaultPrevented).toBe(false)
    })

    it('keeps the browser default when NO block is focused (chords pass through)', () => {
      const opts = makeOptions({ focusedBlockId: null })
      renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      const enter = dispatchKey({ key: 'Enter', ctrlKey: true })
      const dot = dispatchKey({ key: '.', ctrlKey: true })

      expect(enter.defaultPrevented).toBe(false)
      expect(dot.defaultPrevented).toBe(false)
    })
  })

  describe('Cleanup', () => {
    it('removes event listeners on unmount', () => {
      const opts = makeOptions()
      const { unmount } = renderHook(() => useBlockTreeKeyboardShortcuts(opts))

      unmount()

      // After unmount, keyboard events should not trigger callbacks
      fireEvent.keyDown(document, { key: '.', ctrlKey: true })
      fireEvent.keyDown(document, { key: 'Enter', ctrlKey: true })
      fireEvent.keyDown(document, { key: '1', ctrlKey: true, altKey: true })

      expect(opts.toggleCollapse).not.toHaveBeenCalled()
      expect(opts.handleToggleTodo).not.toHaveBeenCalled()
      expect(opts.handleSlashCommand).not.toHaveBeenCalled()
    })
  })
})
