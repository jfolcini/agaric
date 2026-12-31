// Split from the page-blocks.test.ts monolith. Concern: undo store
// integration, the ref-counted page-store registry, and the undo visit a
// provider's mount begins and its unmount ends.
import { invoke } from '@tauri-apps/api/core'
import { render } from '@testing-library/react'
import { createElement, type ReactElement, type ReactNode, useContext } from 'react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { makeBlock, makeBlockRow, withOps } from '@/__tests__/fixtures'
import {
  type CommandReturns,
  deleteResp,
  strictInvokeFallback,
  stubInvoke,
} from '@/__tests__/helpers/invoke'
import type { BlockRow, OpRef } from '@/lib/bindings'
import {
  _resetGraphStructureEventsForTest,
  DEBOUNCE_MS as GRAPH_DEBOUNCE_MS,
  getGraphStructureKey,
} from '@/lib/graph-structure-events'
import { _resetPrefetchPageSubtreeForTest } from '@/lib/prefetch-page-subtree'
import {
  createPageBlockStore,
  forEachPageStore,
  getPageStore,
  PageBlockContext,
  type PageBlockState,
  PageBlockStoreProvider,
} from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

const TEST_SPACE_ID = 'SPACE_TEST'

// `load_page_subtree` now returns `{ blocks, truncated, total }`
// (the `PageSubtree` wrapper) instead of a bare `BlockRow[]`. `load()` reads
// `.blocks` and surfaces `.truncated`/`.total`. This helper wraps a row array
// in the un-truncated shape so the many `load()` mocks below keep their
// intent (a full, non-truncated page load) without each spelling out the
// wrapper. See the dedicated truncation test for the `truncated: true` path.
function subtreeResp(blocks: BlockRow[]): CommandReturns['load_page_subtree'] {
  return { blocks, truncated: false, total: blocks.length }
}

// `createBelow` now generates the new block's id CLIENT-SIDE (a
// ULID) BEFORE the create IPC, so the row can be spliced in optimistically. Mock
// the generator deterministically (`CID_1`, `CID_2`, …, reset per test) so tests
// can address the new block by a stable, predictable id instead of a random
// ULID. `resetClientIds` runs in `beforeEach`.
const { newBlockIdMock, resetClientIds } = vi.hoisted(() => {
  let counter = 0
  return {
    newBlockIdMock: () => `CID_${++counter}`,
    resetClientIds: () => {
      counter = 0
    },
  }
})
vi.mock('@/lib/block-id', () => ({
  newBlockId: newBlockIdMock,
}))

// --- Mock for undo store (used by notifyUndoNewAction in page-blocks.ts) ---
const mockOnNewAction = vi.fn()
const mockBeginVisit = vi.fn()
const mockEndVisit = vi.fn()
const mockUndoRefs = vi.fn()
const mockUndoPages = new Map<string, { undoStack: { coalesceKey: string }[] }>()
vi.mock('@/stores/undo', () => ({
  useUndoStore: {
    getState: () => ({
      onNewAction: mockOnNewAction,
      undoRefs: mockUndoRefs,
      beginVisit: mockBeginVisit,
      endVisit: mockEndVisit,
      pages: mockUndoPages,
    }),
  },
}))

// Mock the global block store (focus/selection) — page-blocks.ts imports it for cross-store updates
let mockGlobalBlockState = {
  focusedBlockId: null as string | null,
  selectedBlockIds: [] as string[],
}
const mockGlobalSetState = vi.fn()
// Load() clears phantom focus via the store ACTION (setFocused), not
// raw setState. Mirror the real action's semantics (clearing focus also
// clears the coupled selection) so state assertions hold after the call.
const mockSetFocused = vi.fn((blockId: string | null) => {
  mockGlobalBlockState = { focusedBlockId: blockId, selectedBlockIds: [] }
})
// Load() prunes remotely-deleted ids from the global selection via the
// store ACTION (setSelected). Mirror the real action so post-load assertions
// can read the pruned selection back off the mock.
const mockSetSelected = vi.fn((ids: string[]) => {
  mockGlobalBlockState = { ...mockGlobalBlockState, selectedBlockIds: ids }
})
vi.mock('@/stores/blocks', () => ({
  useBlockStore: {
    getState: () => ({
      ...mockGlobalBlockState,
      setFocused: mockSetFocused,
      setSelected: mockSetSelected,
    }),
    setState: (...args: unknown[]) => mockGlobalSetState(...args),
  },
}))

let store: StoreApi<PageBlockState>

describe('PageBlockStore', () => {
  beforeEach(() => {
    store = createPageBlockStore('PAGE_1')
    mockGlobalBlockState = { focusedBlockId: null, selectedBlockIds: [] }
    // `load()` now early-returns when `currentSpaceId` is
    // null/undefined (pre-bootstrap). Seed the space store so the
    // existing post-bootstrap load tests still drive the IPC path.
    // The pre-bootstrap no-op contract is exercised in its own test.
    useSpaceStore.setState({ currentSpaceId: TEST_SPACE_ID })
    vi.clearAllMocks()
    // Every test installs its own persistent implementation, so restore the
    // strict base first — otherwise one test's handlers would serve the next.
    mockedInvoke.mockImplementation(strictInvokeFallback)
    // Reset the client-ULID counter so each test's first
    // `createBelow` mints `CID_1` deterministically.
    resetClientIds()
    // The prefetch map is a module-level singleton; reset it so a
    // prefetch parked by one test can never leak into the next.
    _resetPrefetchPageSubtreeForTest()
  })

  describe('undo store integration', () => {
    it('createBelow calls onNewAction after successful create', async () => {
      const block = makeBlock({ id: 'A', position: 0 })
      store.setState({ blocks: [block] })

      stubInvoke(mockedInvoke, {
        create_block: () =>
          withOps(makeBlockRow({ id: 'NEW', block_type: 'text', content: '', position: 1 })),
      })

      await store.getState().createBelow('A')

      // `create_block` answers `WithOps<BlockRow>`, so the refs arm is the one
      // that fires; the refs themselves are the subject of the block below.
      expect(mockOnNewAction).toHaveBeenCalledWith('PAGE_1', [])
    })

    it('edit calls onNewAction after successful edit', async () => {
      store.setState({
        blocks: [makeBlock({ id: 'A', content: 'old' })],
      })
      stubInvoke(mockedInvoke, {
        edit_block: () =>
          withOps(makeBlockRow({ id: 'A', block_type: 'text', content: 'new', position: 0 })),
      })

      await store.getState().edit('A', 'new')

      expect(mockOnNewAction).toHaveBeenCalledWith('PAGE_1', [], 'edit:A')
    })

    it('remove calls onNewAction after successful delete', async () => {
      store.setState({
        blocks: [makeBlock({ id: 'A' })],
      })
      stubInvoke(mockedInvoke, { delete_block: () => deleteResp('A') })

      await store.getState().remove('A')

      expect(mockOnNewAction).toHaveBeenCalledWith('PAGE_1', [])
    })

    it('does NOT call onNewAction when createBelow fails', async () => {
      const block = makeBlock({ id: 'A', position: 0 })
      store.setState({ blocks: [block] })

      stubInvoke(mockedInvoke, { create_block: () => Promise.reject(new Error('create failed')) })

      await store.getState().createBelow('A')

      expect(mockOnNewAction).not.toHaveBeenCalled()
    })

    it('does NOT call onNewAction when edit fails', async () => {
      store.setState({
        blocks: [makeBlock({ id: 'A', content: 'old' })],
      })
      stubInvoke(mockedInvoke, {
        edit_block: () => Promise.reject(new Error('edit failed')),
        save_draft: () => null,
      })

      await store.getState().edit('A', 'new')

      expect(mockOnNewAction).not.toHaveBeenCalled()
    })

    it('does NOT call onNewAction when remove fails', async () => {
      store.setState({
        blocks: [makeBlock({ id: 'A' })],
      })
      stubInvoke(mockedInvoke, { delete_block: () => Promise.reject(new Error('delete failed')) })

      await store.getState().remove('A')

      expect(mockOnNewAction).not.toHaveBeenCalled()
    })

    // -------------------------------------------------------------------------
    // HOUSEKEEPING deletes must not occupy the user's undo stack.
    //
    // The leaked-empty-block cleanup fires on focus-leave and deletes a block
    // the user never asked it to. Routing that through the normal
    // `notifyUndoNewAction` made it the top undo entry, so the user's next
    // Ctrl+Z reverted an invisible cleanup instead of their own last action
    // (and, because `onNewAction` also clears `redoStack`, it ate a pending
    // Ctrl+Y as well). `remove(id, { undoable: false })` skips the undo
    // notification and NOTHING else — the op, the soft delete, sync and Trash
    // are unchanged, and the graph-structure signal still fires because the
    // link topology really did change.
    //
    // Both arms are asserted deliberately: the suppression must not be able to
    // silently disable undo for a real, user-initiated delete.
    // -------------------------------------------------------------------------
    describe('#4729 housekeeping deletes are not undoable', () => {
      const DELETE_REFS: OpRef[] = [{ device_id: 'dev1', seq: 7 }]
      const stubDelete = (): void => {
        stubInvoke(mockedInvoke, { delete_block: () => deleteResp('A', DELETE_REFS) })
      }

      it('remove with { undoable: false } does NOT notify the undo store', async () => {
        store.setState({ blocks: [makeBlock({ id: 'A' }), makeBlock({ id: 'B' })] })
        stubDelete()

        await store.getState().remove('A', { undoable: false })

        expect(mockOnNewAction).not.toHaveBeenCalled()
      })

      it('one that follows the edit that emptied the block joins that edit, no other', async () => {
        const topIs = (coalesceKey: string) =>
          mockUndoPages.set('PAGE_1', { undoStack: [{ coalesceKey }] })
        onTestFinished(() => mockUndoPages.clear())
        for (const [top, joins] of [
          ['edit:B', false],
          ['edit:A', true],
        ] as const) {
          topIs(top)
          store.setState({ blocks: [makeBlock({ id: 'A' }), makeBlock({ id: 'B' })] })
          stubDelete()
          await store.getState().remove('A', { undoable: false })
          expect(mockOnNewAction.mock.calls).toEqual(
            joins ? [['PAGE_1', DELETE_REFS, 'edit:A']] : [],
          )
        }
      })

      it('undoes the ops that made the block, and deletes it only when that is refused', async () => {
        const madeBy: OpRef[] = [{ device_id: 'dev1', seq: 3 }]
        for (const [undo, sent] of [
          [() => Promise.resolve(), []],
          [() => Promise.reject(new Error('refused')), ['delete_block']],
        ] as const) {
          mockedInvoke.mockClear()
          store.setState({ blocks: [makeBlock({ id: 'A' }), makeBlock({ id: 'B' })] })
          mockUndoRefs.mockImplementationOnce(undo)
          stubInvoke(mockedInvoke, { delete_block: () => deleteResp('A') })
          await store.getState().remove('A', { undoable: false, madeBy })
          expect(mockUndoRefs).toHaveBeenLastCalledWith(madeBy)
          expect(mockedInvoke.mock.calls.map(([command]) => command)).toEqual(sent)
          expect(store.getState().blocks.map((b) => b.id)).toEqual(['B'])
        }
      })

      it('remove with { undoable: true } notifies the undo store (explicit opt-in)', async () => {
        store.setState({ blocks: [makeBlock({ id: 'A' }), makeBlock({ id: 'B' })] })
        stubDelete()

        await store.getState().remove('A', { undoable: true })

        expect(mockOnNewAction).toHaveBeenCalledWith('PAGE_1', DELETE_REFS)
      })

      it('a user-initiated remove still notifies the undo store (no options)', async () => {
        store.setState({ blocks: [makeBlock({ id: 'A' }), makeBlock({ id: 'B' })] })
        stubDelete()

        await store.getState().remove('A')

        expect(mockOnNewAction).toHaveBeenCalledWith('PAGE_1', DELETE_REFS)
      })

      it('the block is still deleted, and the delete IPC still issued', async () => {
        store.setState({ blocks: [makeBlock({ id: 'A' }), makeBlock({ id: 'B' })] })
        stubDelete()

        await store.getState().remove('A', { undoable: false })

        expect(mockedInvoke).toHaveBeenCalledWith('delete_block', { blockId: 'A' })
        expect(store.getState().blocksById.has('A')).toBe(false)
      })

      it('still bumps the graph-structure signal (only the undo half is skipped)', async () => {
        vi.useFakeTimers()
        try {
          _resetGraphStructureEventsForTest()
          store.setState({ blocks: [makeBlock({ id: 'A' }), makeBlock({ id: 'B' })] })
          stubDelete()

          await store.getState().remove('A', { undoable: false })
          vi.advanceTimersByTime(GRAPH_DEBOUNCE_MS + 1)

          expect(getGraphStructureKey()).toBe(1)
        } finally {
          _resetGraphStructureEventsForTest()
          vi.useRealTimers()
        }
      })
    })

    // -------------------------------------------------------------------------
    // Ref-addressed undo: every migrated mutation threads the
    // response's `op_refs` (the exact op-log refs the command appended) into
    // the undo notification, so Ctrl+Z submits captured refs instead of a
    // positional depth. The two batch commands joined in #5140; the durable
    // stack assertion for them lives in `page-blocks.batch-op-refs.test.ts`.
    // -------------------------------------------------------------------------
    describe('#2468 op_refs threading', () => {
      const REFS: OpRef[] = [{ device_id: 'dev1', seq: 42 }]

      it('createBelow forwards the create_block response op_refs', async () => {
        store.setState({ blocks: [makeBlock({ id: 'A', position: 0 })] })
        stubInvoke(mockedInvoke, {
          create_block: () => ({
            op_refs: REFS,
            ...makeBlockRow({ id: 'NEW', block_type: 'text', content: '', position: 1 }),
          }),
        })

        await store.getState().createBelow('A')

        expect(mockOnNewAction).toHaveBeenCalledWith('PAGE_1', REFS)
      })

      it('edit forwards the edit_block response op_refs', async () => {
        store.setState({ blocks: [makeBlock({ id: 'A', content: 'old' })] })
        stubInvoke(mockedInvoke, {
          edit_block: () => ({
            op_refs: REFS,
            ...makeBlockRow({ id: 'A', block_type: 'text', content: 'new', position: 0 }),
          }),
        })

        await store.getState().edit('A', 'new')

        // Edit threads a per-block coalesce key (`edit:<blockId>`) so a
        // block's debounced mid-typing commits + its blur commit fold into one
        // undo entry.
        expect(mockOnNewAction).toHaveBeenCalledWith('PAGE_1', REFS, 'edit:A')
      })

      it('remove forwards the delete_block response op_refs', async () => {
        store.setState({ blocks: [makeBlock({ id: 'A' })] })
        stubInvoke(mockedInvoke, { delete_block: () => deleteResp('A', REFS) })

        await store.getState().remove('A')

        expect(mockOnNewAction).toHaveBeenCalledWith('PAGE_1', REFS)
      })

      it('reorder forwards the move_block response op_refs', async () => {
        store.setState({
          blocks: [
            makeBlock({ id: 'A', position: 0, parent_id: null }),
            makeBlock({ id: 'B', position: 1, parent_id: null }),
            makeBlock({ id: 'C', position: 2, parent_id: null }),
          ],
        })
        stubInvoke(mockedInvoke, {
          move_block: () => ({
            op_refs: REFS,
            block_id: 'C',
            new_parent_id: null,
            new_position: 0,
          }),
        })

        await store.getState().reorder('C', 0)

        expect(mockOnNewAction).toHaveBeenCalledWith('PAGE_1', REFS)
      })

      it('moveToParent forwards the move_block response op_refs', async () => {
        store.setState({
          blocks: [
            makeBlock({ id: 'A', position: 0, parent_id: null }),
            makeBlock({ id: 'B', position: 1, parent_id: null }),
          ],
        })
        stubInvoke(mockedInvoke, {
          move_block: () => ({ op_refs: REFS, block_id: 'A', new_parent_id: 'B', new_position: 1 }),
          load_page_subtree: () => subtreeResp([]),
        })

        await store.getState().moveToParent('A', 'B', 0)

        expect(mockOnNewAction).toHaveBeenCalledWith('PAGE_1', REFS)
      })

      it('moveBlocks (batch) forwards the move_blocks_batch response op_refs', async () => {
        store.setState({
          blocks: [
            makeBlock({ id: 'A', position: 0, parent_id: null }),
            makeBlock({ id: 'B', position: 1, parent_id: null }),
          ],
        })
        stubInvoke(mockedInvoke, {
          move_blocks_batch: () => ({
            op_refs: REFS,
            moves: [{ block_id: 'A', new_parent_id: 'B', new_position: 1 }],
          }),
          load_page_subtree: () => subtreeResp([]),
        })

        await store.getState().moveBlocks(['A'], 'B', 0)

        expect(mockOnNewAction).toHaveBeenCalledTimes(1)
        expect(mockOnNewAction).toHaveBeenCalledWith('PAGE_1', REFS)
      })

      it('pasteBlocks forwards the paste_blocks response op_refs, as an undo entry of its own', async () => {
        const anchor = makeBlock({ id: 'A', parent_id: 'PAGE_1', position: 0 })
        store.setState({ blocks: [anchor] })
        stubInvoke(mockedInvoke, {
          paste_blocks: () => ({
            op_refs: REFS,
            warnings: [],
            blocks: [makeBlockRow({ id: 'NEW0', content: 'one', parent_id: 'PAGE_1' })],
          }),
          load_page_subtree: () => subtreeResp([anchor]),
        })

        await store.getState().pasteBlocks('A', { kind: 'text', text: 'one' })

        expect(mockOnNewAction).toHaveBeenCalledTimes(1)
        expect(mockOnNewAction).toHaveBeenCalledWith('PAGE_1', REFS, undefined, { merge: false })
      })
    })
  })
  describe('#1075 page-store registry (ref-counted)', () => {
    // PageBlockStoreProvider declares `children` as a required prop, so the props
    // arg must include it. We cast to a permissive shape here to keep the props
    // object simple while satisfying both TS and the noChildrenProp lint rule.
    const Provider = PageBlockStoreProvider as unknown as (props: {
      pageId: string
      children?: ReactNode
    }) => ReactElement

    it('getPageStore returns the SAME store instance the provider gives its context', () => {
      const pageId = 'IDENTITY_PAGE'
      // A probe inside the provider tree captures the exact store the React
      // context hands to consumers (usePageBlockStoreApi reads PageBlockContext).
      let contextStore: StoreApi<PageBlockState> | undefined
      function Probe(): null {
        contextStore = useContext(PageBlockContext) ?? undefined
        return null
      }
      const view = render(createElement(Provider, { pageId }, createElement(Probe)))

      expect(contextStore).toBeDefined()
      // The single source of truth: the registry exposes the very instance the
      // editor renders from — so getPageStore(pageId).load() reloads in place.
      expect(getPageStore(pageId)).toBe(contextStore)

      view.unmount()
      expect(getPageStore(pageId)).toBeUndefined()
    })

    it('two providers for the same pageId → one slot; unmounting one keeps the store, last unmount cleans up', () => {
      const pageId = 'GUARD_PAGE'
      expect(getPageStore(pageId)).toBeUndefined()

      // Mount provider A → registers store A (refCount 1).
      const a = render(createElement(Provider, { pageId }, 'a'))
      const storeA = getPageStore(pageId)
      expect(storeA).toBeDefined()

      // Mount provider B for the same pageId → shares the slot (refCount 2);
      // the slot adopts the newest mounted provider's store so getPageStore
      // tracks the active provider.
      const b = render(createElement(Provider, { pageId }, 'b'))
      const storeB = getPageStore(pageId)
      expect(storeB).toBeDefined()

      // Unmount provider A: ref-count drops to 1 — the slot (and its store)
      // MUST survive because B is still mounted.
      a.unmount()
      expect(getPageStore(pageId)).toBe(storeB)

      // Only when the LAST provider unmounts does the slot disappear.
      b.unmount()
      expect(getPageStore(pageId)).toBeUndefined()
    })

    it('#1560 — out-of-order unmount (slot owner first) re-points to a live store, never strands an orphan', () => {
      const pageId = 'ORPHAN_GUARD_PAGE'
      expect(getPageStore(pageId)).toBeUndefined()

      // Mount provider A → registers store A (refCount 1, slot.store = A).
      const a = render(createElement(Provider, { pageId }, 'a'))
      const storeA = getPageStore(pageId)
      expect(storeA).toBeDefined()

      // Mount provider B for the same pageId → shares the slot (refCount 2);
      // the slot ADOPTS B's store so getPageStore now tracks B.
      const b = render(createElement(Provider, { pageId }, 'b'))
      const storeB = getPageStore(pageId)
      expect(storeB).toBeDefined()
      // Each provider creates its own store instance, so the two differ — that
      // is what makes a dangling pointer observable.
      expect(storeB).not.toBe(storeA)

      // Unmount the slot OWNER (B, the newer provider) FIRST — the out-of-order
      // case. Without the re-point fallback the slot would still point at B's
      // now-unmounted store; with it the slot adopts the surviving provider A.
      b.unmount()
      expect(getPageStore(pageId)).toBe(storeA)
      // And never the orphaned (unmounted) store.
      expect(getPageStore(pageId)).not.toBe(storeB)

      // Final unmount of A cleans the slot entirely.
      a.unmount()
      expect(getPageStore(pageId)).toBeUndefined()
    })

    it('forEachPageStore iterates only currently-mounted stores', () => {
      const p1 = 'EACH_PAGE_1'
      const p2 = 'EACH_PAGE_2'
      const v1 = render(createElement(Provider, { pageId: p1 }, 'a'))
      const v2 = render(createElement(Provider, { pageId: p2 }, 'b'))

      const seen = new Map<string, StoreApi<PageBlockState>>()
      forEachPageStore((pId, storeApi) => seen.set(pId, storeApi))
      expect(seen.get(p1)).toBe(getPageStore(p1))
      expect(seen.get(p2)).toBe(getPageStore(p2))

      v1.unmount()
      const after = new Set<string>()
      forEachPageStore((pageId) => after.add(pageId))
      expect(after.has(p1)).toBe(false)
      expect(after.has(p2)).toBe(true)

      v2.unmount()
    })
  })
  describe('the undo visit of a page (#753, #7599)', () => {
    // PageBlockStoreProvider declares `children` as required; cast keeps the
    // props object simple (same pattern as the registry-guard tests above).
    const Provider = PageBlockStoreProvider as unknown as (props: {
      pageId: string
      children?: ReactNode
    }) => ReactElement

    it('begins when the provider mounts and ends when it unmounts', () => {
      const pageId = 'JOURNAL_DAY_PAGE'

      // Journal day pages mount one provider per DaySection and have no
      // PageEditor-style clear path — the provider unmount is the only
      // place their undo state can be released.
      const view = render(createElement(Provider, { pageId }, 'x'))
      expect(mockBeginVisit.mock.calls).toEqual([[pageId]])
      expect(mockEndVisit).not.toHaveBeenCalled()

      view.unmount()
      expect(mockEndVisit.mock.calls).toEqual([[pageId]])
    })

    it('goes on while a second provider of the page mounts and the first unmounts', () => {
      const pageId = 'GUARD_PAGE_UNDO'

      const a = render(createElement(Provider, { pageId }, 'a'))
      const b = render(createElement(Provider, { pageId }, 'b'))
      a.unmount()
      expect(mockBeginVisit.mock.calls).toEqual([[pageId]])
      expect(mockEndVisit).not.toHaveBeenCalled()

      b.unmount()
      expect(mockEndVisit.mock.calls).toEqual([[pageId]])
    })
  })
})
