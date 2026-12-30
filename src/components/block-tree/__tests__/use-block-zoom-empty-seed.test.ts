/**
 * Tests for useBlockZoomEmptySeed.
 *
 * Validates:
 * - Happy path: zooming into a LEAF block creates a child UNDER the zoom root
 *   via a NON-wholesale splice (the rest of the page is preserved) and focuses
 *   the new child.
 * - No-op when the zoom root already has children.
 * - No-op when not zoomed.
 * - Re-arms after child deletion or same-cardinality reparenting.
 * - Does not duplicate an in-flight seed or clobber a newer root's guard.
 * - Re-zoom guard: a child that appeared while the create IPC was in flight is
 *   not duplicated.
 * - Error path: failure toast.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, renderHook, waitFor } from '@testing-library/react'
import type { TFunction } from 'i18next'
import { createElement, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { makeBlock, makeBlockRow, withOps } from '@/__tests__/fixtures'
import { type CommandReturns, deferred, stubInvoke } from '@/__tests__/helpers/invoke'
import { listenersLeftBy } from '@/__tests__/helpers/listeners'
import { useBlockZoomEmptySeed } from '@/components/block-tree/use-block-zoom-empty-seed'
import { useBlockStore } from '@/stores/blocks'
import { deleteBlockIfLeakedEmpty } from '@/stores/empty-block-cleanup'
import { createPageBlockStore, type PageBlockState } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

// What it deletes is its own tests' and the spec's (`e2e/keys-in-blocks.spec.ts`).
vi.mock('@/stores/empty-block-cleanup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/empty-block-cleanup')>()),
  deleteBlockIfLeakedEmpty: vi.fn(async () => true),
}))

const mockedInvoke = vi.mocked(invoke)

let pageStore: StoreApi<PageBlockState>

/**
 * What `create_block` answers: `WithOps<BlockRow>`, not the bare row. The seed
 * splices the response straight into the store, so `op_refs` rides along into
 * the block the assertions below compare against.
 */
function created(id: string, parentId: string): CommandReturns['create_block'] {
  return withOps(makeBlockRow({ id, content: '', parent_id: parentId, position: 0 }))
}

type CreateDeferred = ReturnType<typeof deferred<CommandReturns['create_block']>>

/**
 * Park one `create_block` per zoom root, keyed by `parentId`.
 *
 * The hook's in-flight guard is per-root, so these tests settle roots in an
 * order — and sometimes not at all — that a positional `…Once` queue cannot
 * express. The returned map is also the test's "has the IPC started?" probe.
 */
function parkCreates(): Map<string, CreateDeferred> {
  const pending = new Map<string, CreateDeferred>()
  stubInvoke(mockedInvoke, {
    create_block: (args) => {
      const parentId = args['parentId'] as string
      let park = pending.get(parentId)
      if (!park) {
        park = deferred<CommandReturns['create_block']>()
        pending.set(parentId, park)
      }
      return park.promise
    },
  })
  return pending
}

function makeParams(
  overrides?: Partial<Parameters<typeof useBlockZoomEmptySeed>[0]>,
): Parameters<typeof useBlockZoomEmptySeed>[0] {
  return {
    enabled: true,
    loading: false,
    zoomedBlockId: 'LEAF',
    zoomRootHasChildren: false,
    pageStore,
    t: vi.fn((key: string) => key) as unknown as TFunction,
    ...overrides,
  }
}

function useSeedWithLayoutBoundary({
  params,
  resolveOnLayout,
  resolveOnLayoutCleanup,
}: {
  params: Parameters<typeof useBlockZoomEmptySeed>[0]
  resolveOnLayout?: (() => void) | undefined
  resolveOnLayoutCleanup?: (() => void) | undefined
}): void {
  useBlockZoomEmptySeed(params)
  // Registered after the hook's own committed-context lifecycle. This lets a
  // regression test settle the old IPC in the commit -> passive-effect window:
  // a layout context update/cleanup has already run, while a passive one has not.
  useLayoutEffect(() => {
    resolveOnLayout?.()
    return () => resolveOnLayoutCleanup?.()
  }, [resolveOnLayout, resolveOnLayoutCleanup])
}

function SeedLayoutBoundary(props: Parameters<typeof useSeedWithLayoutBoundary>[0]): null {
  useSeedWithLayoutBoundary(props)
  return null
}

function LayoutSignal({ onLayout }: { onLayout: () => void }): null {
  useLayoutEffect(() => onLayout(), [onLayout])
  return null
}

async function flushSeedPromiseChain(): Promise<void> {
  // createBlock's typed-error wrapper, unwrap, reconciliation, and finally each
  // add a promise continuation. Drain microtasks only: yielding a macrotask
  // here would also run passive effects and erase the timing boundary.
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

beforeEach(() => {
  vi.clearAllMocks()
  // A seed block is created in the active space.
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  pageStore = createPageBlockStore('PAGE_1')
  pageStore.setState({ loading: false })
  useBlockStore.setState({ focusedBlockId: null, selectedBlockIds: [] })
})

describe('useBlockZoomEmptySeed', () => {
  it.each([
    ['the menu of a button pressed since the zoom stays open', ['button'], null],
    ['a button pressed before another place does not keep the caret', ['button', 'page'], 'CHILD'],
  ])('%s', async (_name, pressed, focused) => {
    const pending = parkCreates()
    pageStore.setState({
      blocks: [makeBlock({ id: 'LEAF', position: 0, parent_id: null, depth: 0 })],
    })
    const button = document.createElement('button')
    document.body.append(button)
    renderHook(() => useBlockZoomEmptySeed(makeParams()))
    for (const place of pressed) fireEvent.pointerDown(place === 'button' ? button : document.body)

    pending.get('LEAF')?.resolve(created('CHILD', 'LEAF'))

    await waitFor(() => expect(pageStore.getState().blocks.map((b) => b.id)).toContain('CHILD'))
    expect(useBlockStore.getState().focusedBlockId).toBe(focused)
    button.remove()
  })

  // The zoom shows once the page's blocks are there.
  it('leaves the menu of a button pressed while the page loaded open', async () => {
    const pending = parkCreates()
    pageStore.setState({
      blocks: [makeBlock({ id: 'LEAF', position: 0, parent_id: null, depth: 0 })],
    })
    const button = document.createElement('button')
    document.body.append(button)
    const { rerender } = renderHook((props) => useBlockZoomEmptySeed(props), {
      initialProps: makeParams({ loading: true, zoomedBlockId: null }),
    })
    fireEvent.pointerDown(button)
    rerender(makeParams())

    pending.get('LEAF')?.resolve(created('CHILD', 'LEAF'))

    await waitFor(() => expect(pageStore.getState().blocks.map((b) => b.id)).toContain('CHILD'))
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    button.remove()
  })

  it('takes the caret after the last line is deleted from its menu', async () => {
    const pending = parkCreates()
    pageStore.setState({
      blocks: [makeBlock({ id: 'LEAF', position: 0, parent_id: null, depth: 0 })],
    })
    const button = document.createElement('button')
    document.body.append(button)
    const { rerender } = renderHook((props) => useBlockZoomEmptySeed(props), {
      initialProps: makeParams({ zoomRootHasChildren: true }),
    })
    fireEvent.pointerDown(button)
    rerender(makeParams())

    pending.get('LEAF')?.resolve(created('CHILD', 'LEAF'))

    await waitFor(() => expect(useBlockStore.getState().focusedBlockId).toBe('CHILD'))
    button.remove()
  })

  it('stops listening for presses once the pane is gone', () => {
    const left = listenersLeftBy(document, () =>
      renderHook(() => useBlockZoomEmptySeed(makeParams({ enabled: false }))).unmount(),
    )
    expect(left).not.toContain('pointerdown')
  })

  it('takes the caret in a block zoomed into by a button', async () => {
    const pending = parkCreates()
    pageStore.setState({
      blocks: [makeBlock({ id: 'LEAF', position: 0, parent_id: null, depth: 0 })],
    })
    const button = document.createElement('button')
    document.body.append(button)
    const { rerender } = renderHook((props) => useBlockZoomEmptySeed(props), {
      initialProps: makeParams({ zoomedBlockId: null }),
    })
    fireEvent.pointerDown(button)
    rerender(makeParams())

    pending.get('LEAF')?.resolve(created('CHILD', 'LEAF'))

    await waitFor(() => expect(useBlockStore.getState().focusedBlockId).toBe('CHILD'))
    button.remove()
  })

  // No active space: no seed is created; hydration is the trigger.
  it('creates nothing while there is no active space, then seeds once one hydrates', async () => {
    useSpaceStore.setState({ currentSpaceId: null })
    const leaf = makeBlock({ id: 'LEAF', position: 0, parent_id: null, depth: 0 })
    pageStore.setState({ blocks: [leaf] })
    stubInvoke(mockedInvoke, { create_block: () => created('CHILD', 'LEAF') })

    // `t` is stable across renders here, as react-i18next's is: a fresh fn per
    // render would re-run the effect through `t` alone and hide a missing
    // `spaceId` dependency.
    const t = vi.fn((key: string) => key) as unknown as TFunction
    const { rerender } = renderHook(() => useBlockZoomEmptySeed(makeParams({ t })))
    rerender()

    expect(mockedInvoke).not.toHaveBeenCalledWith('create_block', expect.anything())
    expect(pageStore.getState().blocks).toHaveLength(1)

    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    })
    await waitFor(() => {
      expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(['LEAF', 'CHILD'])
    })
    expect(mockedInvoke).toHaveBeenCalledWith(
      'create_block',
      expect.objectContaining({ scope: { kind: 'active', space_id: 'SPACE_1' } }),
    )
  })

  it('seeds a child UNDER the zoomed leaf without clobbering the rest of the page', async () => {
    // OTHER is a sibling of LEAF; the seed must NOT remove it.
    const other = makeBlock({ id: 'OTHER', position: 0, parent_id: null, depth: 0 })
    const leaf = makeBlock({ id: 'LEAF', position: 1, parent_id: null, depth: 0 })
    pageStore.setState({ blocks: [other, leaf] })

    const newChild = created('CHILD', 'LEAF')
    stubInvoke(mockedInvoke, { create_block: () => newChild })

    renderHook(() => useBlockZoomEmptySeed(makeParams()))

    await waitFor(() => {
      expect(pageStore.getState().blocks).toHaveLength(3)
    })
    // The child is created under the zoom root.
    expect(mockedInvoke).toHaveBeenCalledWith('create_block', {
      blockType: 'content',
      content: '',
      parentId: 'LEAF',
      index: null,
      scope: { kind: 'active', space_id: 'SPACE_1' },
      // Zoom-empty seed supplies no client id (null).
      blockId: null,
    })
    // NON-wholesale: OTHER survives, and the child is spliced right after LEAF
    // at depth+1.
    expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(['OTHER', 'LEAF', 'CHILD'])
    expect(pageStore.getState().blocks[2]).toEqual({ ...newChild, depth: 1 })
    // The wrapped setState derives blocksById for `{ blocks }` partials.
    expect(pageStore.getState().blocksById.get('CHILD')).toEqual({ ...newChild, depth: 1 })
    expect(useBlockStore.getState().focusedBlockId).toBe('CHILD')
  })

  it('drops the seed once the zoom ends, and only then, and the line zoomed into after it', async () => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'OTHER', position: 0, parent_id: null, depth: 0 }),
        makeBlock({ id: 'LEAF', position: 1, parent_id: null, depth: 0 }),
      ],
    })
    stubInvoke(mockedInvoke, { create_block: () => created('CHILD', 'LEAF') })
    const drop = vi.mocked(deleteBlockIfLeakedEmpty)
    drop.mockClear()

    const { rerender } = renderHook((props) => useBlockZoomEmptySeed(props), {
      initialProps: makeParams(),
    })
    await waitFor(() => expect(pageStore.getState().blocks).toHaveLength(3))
    rerender(makeParams({ zoomRootHasChildren: true }))
    expect(drop).not.toHaveBeenCalled()

    rerender(makeParams({ zoomedBlockId: null }))
    await waitFor(() => expect(drop).toHaveBeenCalledTimes(2))
    for (const [nth, blockId] of ['CHILD', 'LEAF'].entries()) {
      expect(drop).toHaveBeenNthCalledWith(
        nth + 1,
        expect.objectContaining({ blockId, zoomedBlockId: null, spaceId: 'SPACE_1' }),
      )
    }
    // The caret still in it leaves it be.
    expect(drop.mock.calls[0]?.[0].isStillBlurred()).toBe(false)
  })

  it('drops a seed whose create answers after the zoom ended', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'LEAF', parent_id: null, depth: 0 })] })
    const pending = parkCreates()
    const drop = vi.mocked(deleteBlockIfLeakedEmpty)
    drop.mockClear()
    const { rerender } = renderHook((props) => useBlockZoomEmptySeed(props), {
      initialProps: makeParams(),
    })
    await waitFor(() => expect(pending.has('LEAF')).toBe(true))
    rerender(makeParams({ zoomedBlockId: null }))
    expect(drop).not.toHaveBeenCalled()

    await act(async () => pending.get('LEAF')?.resolve(created('CHILD', 'LEAF')))

    expect(drop.mock.calls.map(([{ blockId }]) => blockId)).toEqual(['CHILD', 'LEAF'])
  })

  it('is a no-op when the zoom root already has children', async () => {
    const leaf = makeBlock({ id: 'LEAF', position: 0, parent_id: null, depth: 0 })
    const existing = makeBlock({ id: 'EXISTING', position: 0, parent_id: 'LEAF', depth: 1 })
    pageStore.setState({ blocks: [leaf, existing] })

    renderHook(() => useBlockZoomEmptySeed(makeParams()))

    await Promise.resolve()
    expect(mockedInvoke).not.toHaveBeenCalledWith('create_block', expect.anything())
    expect(pageStore.getState().blocks).toHaveLength(2)
  })

  it('is a no-op when not zoomed (zoomedBlockId null)', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'LEAF', parent_id: null, depth: 0 })] })

    renderHook(() => useBlockZoomEmptySeed(makeParams({ zoomedBlockId: null })))

    await Promise.resolve()
    expect(mockedInvoke).not.toHaveBeenCalledWith('create_block', expect.anything())
  })

  it('does not re-seed while the zoom root still has the created child', async () => {
    const leaf = makeBlock({ id: 'LEAF', position: 0, parent_id: null, depth: 0 })
    pageStore.setState({ blocks: [leaf] })
    stubInvoke(mockedInvoke, { create_block: () => created('CHILD', 'LEAF') })

    const { rerender } = renderHook((props) => useBlockZoomEmptySeed(props), {
      initialProps: makeParams(),
    })
    await waitFor(() => {
      expect(pageStore.getState().blocks).toHaveLength(2)
    })

    // BlockTree projects the updated tree into this primitive on the next
    // render, so the same zoom root must not seed a second child.
    rerender(makeParams({ zoomRootHasChildren: true }))
    await Promise.resolve()
    const createCalls = mockedInvoke.mock.calls.filter((c) => c[0] === 'create_block')
    expect(createCalls).toHaveLength(1)
  })

  it('does not duplicate when a child appeared while the create IPC was in flight', async () => {
    const leaf = makeBlock({ id: 'LEAF', position: 0, parent_id: null, depth: 0 })
    pageStore.setState({ blocks: [leaf] })

    const pending = parkCreates()

    renderHook(() => useBlockZoomEmptySeed(makeParams()))
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('create_block', expect.anything())
    })

    // A child lands under LEAF before the IPC settles (e.g. a sync reload).
    const raced = makeBlock({ id: 'RACED', content: 'fast', parent_id: 'LEAF', depth: 1 })
    pageStore.setState({ blocks: [leaf, raced] })

    await act(async () => {
      pending.get('LEAF')?.resolve(created('CHILD', 'LEAF'))
      await Promise.resolve()
    })

    // The seed must NOT add a second empty child.
    expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(['LEAF', 'RACED'])
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
  })

  it('shows a failure toast when create_block rejects', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'LEAF', parent_id: null, depth: 0 })] })
    stubInvoke(mockedInvoke, {
      create_block: () => {
        throw new Error('DB error')
      },
    })

    renderHook(() => useBlockZoomEmptySeed(makeParams()))

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.createFirstBlockFailed')
    })
    expect(pageStore.getState().blocks).toHaveLength(1)
  })

  it('resets the idempotency ref on failure so a re-render retries (#1566 recovery)', async () => {
    const leaf = makeBlock({ id: 'LEAF', position: 0, parent_id: null, depth: 0 })
    pageStore.setState({ blocks: [leaf] })

    // First create rejects; the second (on the next render) succeeds — the
    // attempt order IS the subject, so the handler counts its calls.
    let attempts = 0
    stubInvoke(mockedInvoke, {
      create_block: () => {
        attempts += 1
        if (attempts === 1) throw new Error('DB error')
        return created('CHILD', 'LEAF')
      },
    })

    const { rerender } = renderHook((props) => useBlockZoomEmptySeed(props), {
      initialProps: makeParams(),
    })

    // The first attempt fails and surfaces the toast — the zoom pane is blank.
    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.createFirstBlockFailed')
    })
    expect(pageStore.getState().blocks).toHaveLength(1)

    // A subsequent render re-fires the effect (the ref was reset on failure),
    // and the retry succeeds — the user is no longer stranded on a blank pane.
    rerender(makeParams())

    await waitFor(() => {
      expect(pageStore.getState().blocks).toHaveLength(2)
    })
    const createCalls = mockedInvoke.mock.calls.filter((c) => c[0] === 'create_block')
    expect(createCalls).toHaveLength(2)
    expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(['LEAF', 'CHILD'])
    expect(useBlockStore.getState().focusedBlockId).toBe('CHILD')
  })

  it('re-seeds after the created child is deleted', async () => {
    const leaf = makeBlock({ id: 'LEAF', position: 0, parent_id: null, depth: 0 })
    pageStore.setState({ blocks: [leaf] })
    // Two seeds of the SAME root in sequence, so the handler counts: the first
    // child is deleted below and the re-arm must create a distinct second.
    let seeds = 0
    stubInvoke(mockedInvoke, {
      create_block: () => {
        seeds += 1
        return created(`CHILD_${seeds}`, 'LEAF')
      },
    })

    const stableT = vi.fn((key: string) => key) as unknown as TFunction

    const { rerender } = renderHook((props) => useBlockZoomEmptySeed(props), {
      initialProps: makeParams({ t: stableT }),
    })
    await waitFor(() => {
      expect(pageStore.getState().blocks).toHaveLength(2)
    })

    // Observe the first child, then delete it. The true -> false primitive
    // transition re-arms this root even though it was seeded successfully once.
    rerender(makeParams({ t: stableT, zoomRootHasChildren: true }))
    pageStore.setState({ blocks: [leaf] })
    rerender(makeParams({ t: stableT, zoomRootHasChildren: false }))

    await waitFor(() => {
      expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(['LEAF', 'CHILD_2'])
    })
    expect(mockedInvoke.mock.calls.filter((c) => c[0] === 'create_block')).toHaveLength(2)
  })

  it('re-seeds after a same-cardinality reparent makes the zoom root a leaf', async () => {
    const root = makeBlock({ id: 'LEAF', position: 0, parent_id: null, depth: 0 })
    const other = makeBlock({ id: 'OTHER', position: 1, parent_id: null, depth: 0 })
    const child = makeBlock({ id: 'CHILD', position: 0, parent_id: 'LEAF', depth: 1 })
    pageStore.setState({ blocks: [root, child, other] })

    const stableT = vi.fn((key: string) => key) as unknown as TFunction
    stubInvoke(mockedInvoke, { create_block: () => created('SEEDED', 'LEAF') })

    const { rerender } = renderHook((props) => useBlockZoomEmptySeed(props), {
      initialProps: makeParams({ t: stableT, zoomRootHasChildren: true }),
    })
    expect(mockedInvoke).not.toHaveBeenCalledWith('create_block', expect.anything())

    // The array length stays three; only the parent/depth projection changes.
    const reparented = { ...child, parent_id: 'OTHER', depth: 1 }
    pageStore.setState({ blocks: [root, other, reparented] })
    rerender(makeParams({ t: stableT, zoomRootHasChildren: false }))

    await waitFor(() => {
      expect(pageStore.getState().blocks.map((b) => b.id)).toEqual([
        'LEAF',
        'SEEDED',
        'OTHER',
        'CHILD',
      ])
    })
    expect(mockedInvoke.mock.calls.filter((c) => c[0] === 'create_block')).toHaveLength(1)
  })

  it('does not start a duplicate create while the same root is still in flight', async () => {
    const leaf = makeBlock({ id: 'LEAF', position: 0, parent_id: null, depth: 0 })
    pageStore.setState({ blocks: [leaf] })
    const stableT = vi.fn((key: string) => key) as unknown as TFunction

    const pending = parkCreates()

    const { rerender } = renderHook((props) => useBlockZoomEmptySeed(props), {
      initialProps: makeParams({ t: stableT }),
    })
    await waitFor(() => {
      expect(mockedInvoke.mock.calls.filter((c) => c[0] === 'create_block')).toHaveLength(1)
    })

    // Force the effect through a dependency cycle while the first request is pending.
    rerender(makeParams({ t: stableT, zoomRootHasChildren: true }))
    rerender(makeParams({ t: stableT, zoomRootHasChildren: false }))
    expect(mockedInvoke.mock.calls.filter((c) => c[0] === 'create_block')).toHaveLength(1)

    await act(async () => {
      pending.get('LEAF')?.resolve(created('CHILD', 'LEAF'))
      await Promise.resolve()
    })
  })

  it('reconciles an older root without stealing focus from the current zoom', async () => {
    const rootA = makeBlock({ id: 'A', position: 0, parent_id: null, depth: 0 })
    const rootB = makeBlock({ id: 'B', position: 1, parent_id: null, depth: 0 })
    pageStore.setState({ blocks: [rootA, rootB] })
    const stableT = vi.fn((key: string) => key) as unknown as TFunction
    const pending = parkCreates()

    const { rerender } = renderHook((props) => useBlockZoomEmptySeed(props), {
      initialProps: makeParams({ t: stableT, zoomedBlockId: 'A' }),
    })
    await waitFor(() => expect(pending.has('A')).toBe(true))

    rerender(makeParams({ t: stableT, zoomedBlockId: 'B' }))
    await waitFor(() => expect(pending.has('B')).toBe(true))

    await act(async () => {
      pending.get('A')?.resolve(created('A_CHILD', 'A'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(pageStore.getState().blocks.map((block) => block.id)).toContain('A_CHILD')
    })
    expect(useBlockStore.getState().focusedBlockId).toBeNull()

    // Re-run B's effect while its own request remains outstanding. A's finally
    // must not have cleared B's guard.
    rerender(makeParams({ t: stableT, zoomedBlockId: 'B', zoomRootHasChildren: true }))
    rerender(makeParams({ t: stableT, zoomedBlockId: 'B', zoomRootHasChildren: false }))
    expect(mockedInvoke.mock.calls.filter((c) => c[0] === 'create_block')).toHaveLength(2)

    await act(async () => {
      pending.get('B')?.resolve(created('B_CHILD', 'B'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(pageStore.getState().blocks.map((block) => block.id)).toContain('B_CHILD')
      expect(useBlockStore.getState().focusedBlockId).toBe('B_CHILD')
    })
  })

  it('commits a page-store change before an old create settles from a later layout effect', async () => {
    const oldStore = createPageBlockStore('PAGE_OLD')
    const newStore = createPageBlockStore('PAGE_NEW')
    const oldRoot = makeBlock({ id: 'OLD_ROOT', parent_id: null, depth: 0 })
    const newRoot = makeBlock({ id: 'NEW_ROOT', parent_id: null, depth: 0 })
    oldStore.setState({ blocks: [oldRoot], loading: false })
    newStore.setState({ blocks: [newRoot], loading: false })
    const stableT = vi.fn((key: string) => key) as unknown as TFunction

    const pending = parkCreates()
    const settleOld = (): void => {
      pending.get('OLD_ROOT')?.resolve(created('OLD_CHILD', 'OLD_ROOT'))
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(
        createElement(SeedLayoutBoundary, {
          params: makeParams({
            t: stableT,
            pageStore: oldStore,
            zoomedBlockId: 'OLD_ROOT',
          }),
        }),
      )
    })
    await waitFor(() => expect(pending.has('OLD_ROOT')).toBe(true))

    // The harness layout effect settles OLD after the hook's context lifecycle
    // has committed NEW, but before passive effects would update a passive ref.
    let markLayoutReached: (() => void) | undefined
    const layoutReached = new Promise<void>((resolve) => {
      markLayoutReached = resolve
    })
    const previousActEnvironment = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
    try {
      ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = false
      root.render(
        createElement(SeedLayoutBoundary, {
          params: makeParams({
            t: stableT,
            pageStore: newStore,
            zoomedBlockId: 'NEW_ROOT',
          }),
          resolveOnLayout: () => {
            settleOld()
            markLayoutReached?.()
          },
        }),
      )
      await layoutReached
      await flushSeedPromiseChain()

      expect(oldStore.getState().blocks.map((block) => block.id)).toContain('OLD_CHILD')
      expect(newStore.getState().blocks.map((block) => block.id)).toEqual(['NEW_ROOT'])
      expect(useBlockStore.getState().focusedBlockId).toBeNull()
    } finally {
      ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = previousActEnvironment
      await act(async () => root.unmount())
      container.remove()
    }
  })

  it('clears committed context before an unmount layout cleanup settles the old create', async () => {
    const originStore = createPageBlockStore('PAGE_ORIGIN')
    const rootBlock = makeBlock({ id: 'ORIGIN_ROOT', parent_id: null, depth: 0 })
    originStore.setState({ blocks: [rootBlock], loading: false })
    const stableT = vi.fn((key: string) => key) as unknown as TFunction

    const pending = parkCreates()
    const settleOrigin = (): void => {
      pending.get('ORIGIN_ROOT')?.resolve(created('ORIGIN_CHILD', 'ORIGIN_ROOT'))
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(
        createElement(SeedLayoutBoundary, {
          params: makeParams({
            t: stableT,
            pageStore: originStore,
            zoomedBlockId: 'ORIGIN_ROOT',
          }),
        }),
      )
    })
    await waitFor(() => expect(pending.has('ORIGIN_ROOT')).toBe(true))

    // Replace the seed with a layout-only signal. The seed's layout cleanup
    // must invalidate focus ownership before the signal settles the old IPC;
    // a passive cleanup would still be pending in this microtask-only window.
    let markLayoutReached: (() => void) | undefined
    const layoutReached = new Promise<void>((resolve) => {
      markLayoutReached = resolve
    })
    const previousActEnvironment = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
    try {
      ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = false
      root.render(
        createElement(LayoutSignal, {
          onLayout: () => {
            settleOrigin()
            markLayoutReached?.()
          },
        }),
      )
      await layoutReached
      await flushSeedPromiseChain()

      expect(originStore.getState().blocks.map((block) => block.id)).toContain('ORIGIN_CHILD')
      expect(useBlockStore.getState().focusedBlockId).toBeNull()
    } finally {
      ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = previousActEnvironment
      await act(async () => root.unmount())
      container.remove()
    }
  })

  it('does not duplicate A across an A to B to A switch while both creates are pending', async () => {
    const rootA = makeBlock({ id: 'A', position: 0, parent_id: null, depth: 0 })
    const rootB = makeBlock({ id: 'B', position: 1, parent_id: null, depth: 0 })
    pageStore.setState({ blocks: [rootA, rootB] })
    const stableT = vi.fn((key: string) => key) as unknown as TFunction
    const pending = parkCreates()

    const { rerender } = renderHook((props) => useBlockZoomEmptySeed(props), {
      initialProps: makeParams({ t: stableT, zoomedBlockId: 'A' }),
    })
    await waitFor(() => expect(pending.has('A')).toBe(true))

    rerender(makeParams({ t: stableT, zoomedBlockId: 'B' }))
    await waitFor(() => expect(pending.has('B')).toBe(true))
    rerender(makeParams({ t: stableT, zoomedBlockId: 'A' }))

    const createCalls = mockedInvoke.mock.calls.filter((call) => call[0] === 'create_block')
    expect(createCalls).toHaveLength(2)
    expect(
      createCalls.filter((call) => (call[1] as { parentId: string }).parentId === 'A'),
    ).toHaveLength(1)

    await act(async () => {
      pending.get('B')?.resolve(created('B_CHILD', 'B'))
      pending.get('A')?.resolve(created('A_CHILD', 'A'))
      await Promise.resolve()
    })
  })
})
