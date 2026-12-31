/**
 * Tests for useJournalBlockCreation hook.
 *
 * Validates:
 *  - Creates a page via createPageInSpace and defers seed-block creation
 * To BlockTree's autoCreateFirstBlock effect when no template
 *    is configured for the active space
 *  - Skips page creation when an entry already exists in pageMap
 *  - Skips page creation when an entry already exists in createdPages (local)
 *  - Renders the day the backend created, journal template included,
 * and focuses its first block without inserting the template
 *    a second time
 *  - Surfaces a toast on errors and bails out gracefully
 *  - Refuses to create a page without an active space
 *
 * The no-template branch no longer calls `createBlock` itself.
 * `BlockTree.autoCreateFirstBlock` is the single owner of seed-block
 * creation on a fresh daily page; firing a second `createBlock` here used
 * to race that effect and produce two blocks for the same page.
 */

import { invoke, type InvokeArgs } from '@tauri-apps/api/core'
import { act, render, renderHook, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { createElement } from 'react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlock, makeBlockRow, withOps } from '@/__tests__/fixtures'
import { deferred, mockInvokeCommands, type TypedInvokeHandlers } from '@/__tests__/helpers/invoke'
import { setActiveEditor } from '@/editor/active-editor'
import { templateCaretBlock, useJournalBlockCreation } from '@/hooks/useJournalBlockCreation'
import { unwrap } from '@/lib/app-error'
import type { WithOps } from '@/lib/bindings'
import type { BlockRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { createBlock } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import type { NameChange } from '@/lib/name-change-bus'
import { subscribeToNameChanges } from '@/lib/name-change-bus'
import {
  _resetPrefetchPageSubtreeForTest,
  consumePrefetchedPageSubtree,
} from '@/lib/prefetch-page-subtree'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import type { FlatBlock } from '@/lib/tree-utils'
import { useBlockStore } from '@/stores/blocks'
import { getPageStore, PageBlockStoreProvider } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

function stubInvoke(handlers: Readonly<TypedInvokeHandlers>): void {
  mockedInvoke.mockImplementation(mockInvokeCommands(handlers))
}

/** The answer of `query_by_property` in a space without a journal template. */
const NO_TEMPLATE = { items: [], next_cursor: null, has_more: false, total_count: null }

/** `create_block` answers with the row inside the `op_refs` envelope. */
function createdBlock(parentId: string, position: number): WithOps<BlockRow> {
  return withOps(makeBlockRow({ id: 'B1', content: '', parent_id: parentId, position }))
}

// PageBlockStoreProvider declares `children` as required; the cast keeps the
// createElement call free of an explicit children prop.
const Provider = PageBlockStoreProvider as unknown as (props: {
  pageId: string
}) => ReturnType<typeof PageBlockStoreProvider>

/** Mount the day's page store holding `blocks`, as DaySection's provider does. */
function mountDay(blocks: FlatBlock[], pageId = 'PEXIST'): void {
  render(createElement(Provider, { pageId }))
  const store = getPageStore(pageId)
  if (!store) throw new Error('page store not registered')
  act(() => store.setState({ blocks, blocksById: new Map(blocks.map((b) => [b.id, b])) }))
}

beforeEach(() => {
  vi.clearAllMocks()
  _resetPrefetchPageSubtreeForTest()
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
  useBlockStore.setState({
    focusedBlockId: null,
    selectedBlockIds: [],
    selectionAnchorId: null,
    selectionFocusId: null,
  })
})

interface PageCreatedCall {
  dateStr: string
  pageId: string
}

interface SetupResult {
  result: { current: ReturnType<typeof useJournalBlockCreation> }
  rerender: (props: {
    pageMap: Map<string, string>
    onPageCreated: (dateStr: string, pageId: string) => void
  }) => void
  pageCreatedCalls: PageCreatedCall[]
  unmount: () => void
}

function setup(initialPageMap = new Map<string, string>()): SetupResult {
  const pageCreatedCalls: PageCreatedCall[] = []
  const onPageCreated = (dateStr: string, pageId: string) => {
    pageCreatedCalls.push({ dateStr, pageId })
  }
  const rendered = renderHook(
    ({ pageMap, onPageCreated: cb }) => useJournalBlockCreation({ pageMap, onPageCreated: cb }),
    { initialProps: { pageMap: initialPageMap, onPageCreated } },
  )
  return {
    result: rendered.result,
    rerender: rendered.rerender,
    pageCreatedCalls,
    unmount: rendered.unmount,
  }
}

describe('useJournalBlockCreation', () => {
  it('creates a page and defers seed-block creation when no template is configured', async () => {
    // When no journal template is configured for the active
    // space, the hook MUST NOT call `create_block` for the fresh page.
    // `BlockTree.autoCreateFirstBlock` is the single owner of that
    // seed-block create; calling it here too raced and produced two
    // blocks for the same page.
    stubInvoke({ create_page_in_space: () => 'PNEW', first_child_for_blocks: () => ({}) })

    const { result, pageCreatedCalls } = setup()

    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    // Page was created for the date with the active space
    expect(mockedInvoke).toHaveBeenCalledWith('create_page_in_space', {
      parentId: null,
      content: '2025-06-15',
      spaceId: 'SPACE_TEST',
    })
    // NO `create_block` IPC: BlockTree owns seed-block creation
    const createBlockCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_block')
    expect(createBlockCalls).toHaveLength(0)
    // onPageCreated callback fired AFTER the template branch resolved —
    // See `useJournalBlockCreation.ts` ordering note. The
    // observable contract for the caller (a single notification with the
    // new page id) is unchanged.
    expect(pageCreatedCalls).toEqual([{ dateStr: '2025-06-15', pageId: 'PNEW' }])
    // createdPages map updated
    expect(result.current.createdPages.get('2025-06-15')).toBe('PNEW')
    expect(useResolveStore.getState().resolveStatus('PNEW')).toBe('active')
  })

  it('parks an empty subtree for a day the backend left empty, so its first load skips the IPC (#5438)', async () => {
    stubInvoke({ create_page_in_space: () => 'PNEW', first_child_for_blocks: () => ({}) })

    const { result } = setup()
    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    await expect(consumePrefetchedPageSubtree('SPACE_TEST', 'PNEW')).resolves.toEqual({
      blocks: [],
      truncated: false,
      total: 0,
    })
  })

  it('parks nothing when the backend seeded the day from its template (#5438)', async () => {
    stubInvoke({
      create_page_in_space: () => 'PNEW',
      first_child_for_blocks: () => ({ PNEW: makeBlockRow({ id: 'T1', parent_id: 'PNEW' }) }),
      query_by_property: () => NO_TEMPLATE,
    })

    const { result } = setup()
    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    expect(consumePrefetchedPageSubtree('SPACE_TEST', 'PNEW')).toBeNull()
    expect(useBlockStore.getState().focusedBlockId).toBe('T1')
  })

  it('parks nothing when the first-child probe fails, so a seeded day is never read as empty (#5438)', async () => {
    stubInvoke({
      create_page_in_space: () => 'PNEW',
      first_child_for_blocks: () => Promise.reject(new Error('probe boom')),
    })

    const { result } = setup()
    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    expect(consumePrefetchedPageSubtree('SPACE_TEST', 'PNEW')).toBeNull()
    expect(result.current.createdPages.get('2025-06-15')).toBe('PNEW')
  })

  // This hook creates a date page in exactly the way the
  // date picker's `handleDateMode` does, but it never calls
  // `useBlockResolve()`, so it cannot use `registerCreatedPage`. Before the
  // bus emission it did not reach the picker's cache at all: a journal day
  // the user is looking at was unfindable by the name it displays.
  it("publishes an 'added' event for the date page it creates", async () => {
    stubInvoke({ create_page_in_space: () => 'PNEW', first_child_for_blocks: () => ({}) })

    const changes: NameChange[] = []
    const unsubscribe = subscribeToNameChanges((c) => changes.push(c))
    try {
      const { result } = setup()
      await act(async () => {
        await result.current.handleAddBlock('2025-06-15')
      })
    } finally {
      unsubscribe()
    }

    expect(changes).toEqual([
      { kind: 'added', entity: 'page', id: 'PNEW', name: '2025-06-15', spaceId: 'SPACE_TEST' },
    ])
  })

  it('publishes nothing when the day already has a page', async () => {
    // The existing-page path still seeds a block; the previous literal stub
    // left it unmodelled, so it resolved `null` off a leaked catch-all.
    stubInvoke({ create_block: () => createdBlock('PEXIST', 1) })

    const changes: NameChange[] = []
    const unsubscribe = subscribeToNameChanges((c) => changes.push(c))
    try {
      const { result } = setup(new Map([['2025-06-15', 'PEXIST']]))
      await act(async () => {
        await result.current.handleAddBlock('2025-06-15')
      })
    } finally {
      unsubscribe()
    }

    // No page came into existence, so nothing to announce — and a spurious
    // event would bump every picker's generation and abort in-flight fills.
    expect(changes).toEqual([])
  })

  it('does not create a new page when one already exists in pageMap', async () => {
    stubInvoke({ create_block: () => createdBlock('PEXIST', 1) })

    const { result, pageCreatedCalls } = setup(new Map([['2025-06-15', 'PEXIST']]))

    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    // No create_page_in_space call
    const createPageCalls = mockedInvoke.mock.calls.filter(
      ([cmd]) => cmd === 'create_page_in_space',
    )
    expect(createPageCalls).toHaveLength(0)

    // create_block under the existing page
    expect(mockedInvoke).toHaveBeenCalledWith('create_block', {
      blockType: 'content',
      content: '',
      parentId: 'PEXIST',
      index: null,
      scope: { kind: 'active', space_id: 'SPACE_TEST' },
      // Direct createBlock supplies no client id (null).
      blockId: null,
    })
    expect(pageCreatedCalls).toHaveLength(0)
  })

  it.each([
    ['its blank last line', [makeBlockRow({ id: 'B_BLANK', content: '', parent_id: 'PSYNC' })], 0],
    ['a new line', [makeBlockRow({ id: 'B_TEXT', content: 'synced', parent_id: 'PSYNC' })], 1],
  ])('shows the page a sync made, with the caret in %s', async (_name, blocks, creates) => {
    stubInvoke({
      load_page_subtree: () => ({ blocks, properties: {}, truncated: false, total: 1 }),
      create_block: () => createdBlock('PSYNC', 2),
    })
    const { result, pageCreatedCalls } = setup()

    await act(async () => {
      await result.current.handleAddBlock('2025-06-15', 'PSYNC')
    })

    const sent = mockedInvoke.mock.calls.map(([cmd]) => cmd)
    expect(sent).not.toContain('create_page_in_space')
    expect(sent.filter((cmd) => cmd === 'create_block')).toHaveLength(creates)
    expect(pageCreatedCalls).toEqual([{ dateStr: '2025-06-15', pageId: 'PSYNC' }])
    expect(useBlockStore.getState().focusedBlockId).toBe(creates ? 'B1' : 'B_BLANK')
  })

  it('does not call createBlock when no template is configured', async () => {
    // Explicit regression: when the space has no journal template, the
    // hook must not call `create_block`. Seed-block creation is delegated to
    // `BlockTree.autoCreateFirstBlock`, which observes the empty page
    // when DaySection mounts BlockTree after `setCreated` fires.
    stubInvoke({ create_page_in_space: () => 'PNEW', first_child_for_blocks: () => ({}) })

    const { result, pageCreatedCalls } = setup()

    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    // Page was created
    expect(mockedInvoke).toHaveBeenCalledWith('create_page_in_space', {
      parentId: null,
      content: '2025-06-15',
      spaceId: 'SPACE_TEST',
    })
    // No `create_block` IPC fired by the hook in the no-template branch
    const createBlockCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_block')
    expect(createBlockCalls).toHaveLength(0)
    // Page-render notification still fires so DaySection can mount BlockTree
    expect(pageCreatedCalls).toEqual([{ dateStr: '2025-06-15', pageId: 'PNEW' }])
  })

  it('shows a toast and bails when there is no active space', async () => {
    useSpaceStore.setState({
      currentSpaceId: null,
      availableSpaces: [],
      isReady: false,
    })

    const { result } = setup()

    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalled()
    // No page was created
    const createPageCalls = mockedInvoke.mock.calls.filter(
      ([cmd]) => cmd === 'create_page_in_space',
    )
    expect(createPageCalls).toHaveLength(0)
  })

  it('shows a toast when create_page_in_space rejects', async () => {
    stubInvoke({ create_page_in_space: () => Promise.reject(new Error('backend down')) })

    const { result } = setup()

    await act(async () => {
      expect(await result.current.handleAddBlock('2025-06-15')).toBe(false)
    })

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalled()
    })
  })

  // The probe only decides the caret; the day it cannot read still
  // renders, and no error toast blames a page that was created.
  it('renders the day and focuses nothing when the first-child probe rejects', async () => {
    stubInvoke({
      create_page_in_space: () => 'PNEW',
      first_child_for_blocks: () => Promise.reject(new Error('backend down')),
    })

    const { result, pageCreatedCalls } = setup()

    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    expect(result.current.createdPages.get('2025-06-15')).toBe('PNEW')
    expect(pageCreatedCalls).toEqual([{ dateStr: '2025-06-15', pageId: 'PNEW' }])
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
  })

  it('does not re-create a page once it exists in createdPages (idempotent)', async () => {
    stubInvoke({
      create_page_in_space: () => 'PNEW',
      first_child_for_blocks: () => ({}),
      create_block: () => createdBlock('PNEW', 0),
    })

    const { result } = setup()

    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    const createPageCallsAfterFirst = mockedInvoke.mock.calls.filter(
      ([cmd]) => cmd === 'create_page_in_space',
    ).length
    expect(createPageCallsAfterFirst).toBe(1)

    // Second call to handleAddBlock for the same date — page already in createdPages
    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    const createPageCallsAfterSecond = mockedInvoke.mock.calls.filter(
      ([cmd]) => cmd === 'create_page_in_space',
    ).length
    expect(createPageCallsAfterSecond).toBe(1)
  })

  // After a sync merged the created page onto another device's page for the day.
  it('adds to the page the map names once it differs from the created one', async () => {
    stubInvoke({
      create_page_in_space: () => 'PNEW',
      first_child_for_blocks: () => ({}),
      create_block: () => createdBlock('POLDER', 0),
    })
    const { result, rerender } = setup()
    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    rerender({ pageMap: new Map([['2025-06-15', 'POLDER']]), onPageCreated: () => {} })
    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_block')).toEqual([
      ['create_block', expect.objectContaining({ parentId: 'POLDER' })],
    ])
  })

  // The journal stays mounted across a space switch: the day page created in
  // one space is not the next space's, which gets its own.
  it('creates the day again after a space switch instead of reusing the old space’s page', async () => {
    stubInvoke({
      create_page_in_space: ({ spaceId }) => `PAGE_IN_${String(spaceId)}`,
      first_child_for_blocks: () => ({}),
    })
    const { result } = setup()
    for (const day of ['2025-06-14', '2025-06-15']) {
      await act(async () => {
        await result.current.handleAddBlock(day)
      })
    }
    expect(result.current.createdPages.get('2025-06-15')).toBe('PAGE_IN_SPACE_TEST')

    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_OTHER' })
    })
    expect(result.current.createdPages.size).toBe(0)
    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    expect([...result.current.createdPages]).toEqual([['2025-06-15', 'PAGE_IN_SPACE_OTHER']])
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_block')).toEqual([])
  })

  it('creates the day in a second space while the first space’s create is out', async () => {
    let answerFirst: (pageId: string) => void = () => {}
    stubInvoke({
      create_page_in_space: ({ spaceId }) =>
        spaceId === 'SPACE_TEST'
          ? new Promise<string>((resolve) => {
              answerFirst = resolve
            })
          : 'PAGE_IN_OTHER',
      first_child_for_blocks: () => ({}),
    })
    const { result } = setup()
    let first: Promise<boolean> = Promise.resolve(false)
    act(() => {
      first = result.current.handleAddBlock('2025-06-15')
    })
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_OTHER' })
    })

    await act(async () => {
      expect(await result.current.handleAddBlock('2025-06-15')).toBe(true)
    })

    expect([...result.current.createdPages]).toEqual([['2025-06-15', 'PAGE_IN_OTHER']])
    await act(async () => {
      answerFirst('PAGE_IN_TEST')
      expect(await first).toBe(true)
    })
    // The first space's day is not shown in the second.
    expect([...result.current.createdPages]).toEqual([['2025-06-15', 'PAGE_IN_OTHER']])
  })

  // `createdPages` is only updated AFTER the whole page-create +
  // template-load sequence settles, so (unlike the previous test, which
  // covers the ALREADY-created case) a genuine double-click BEFORE the
  // first invocation resolves used to see `createdPages`/`pageMap` both
  // empty on both calls and durably create two journal pages for the
  // same date.
  it('does not fire two create_page_in_space IPCs on a double-click before the first resolves', async () => {
    const resolvers: Array<(v: string) => void> = []
    stubInvoke({
      create_page_in_space: () =>
        new Promise<string>((resolve) => {
          resolvers.push(resolve)
        }),
      first_child_for_blocks: () => ({}),
    })

    const { result } = setup()

    let p1: Promise<boolean> = Promise.resolve(false)
    let p2: Promise<boolean> = Promise.resolve(false)
    act(() => {
      p1 = result.current.handleAddBlock('2025-06-15')
      p2 = result.current.handleAddBlock('2025-06-15')
    })

    // The in-flight guard must bail the second call before it ever
    // reaches the IPC — only one create_page_in_space request in flight.
    expect(resolvers).toHaveLength(1)

    await act(async () => {
      resolvers[0]?.('PNEW')
      await Promise.all([p1, p2])
    })
    // The first added the day; the second did nothing.
    expect(await Promise.all([p1, p2])).toEqual([true, false])

    const createPageCalls = mockedInvoke.mock.calls.filter(
      ([cmd]) => cmd === 'create_page_in_space',
    )
    expect(createPageCalls).toHaveLength(1)
  })

  it('does not fire two create_block IPCs on a double-click before the first resolves (existing page)', async () => {
    const resolvers: Array<(v: WithOps<BlockRow>) => void> = []
    stubInvoke({
      create_block: () =>
        new Promise<WithOps<BlockRow>>((resolve) => {
          resolvers.push(resolve)
        }),
    })

    const { result } = setup(new Map([['2025-06-15', 'PEXIST']]))

    let p1: Promise<boolean> = Promise.resolve(false)
    let p2: Promise<boolean> = Promise.resolve(false)
    act(() => {
      p1 = result.current.handleAddBlock('2025-06-15')
      p2 = result.current.handleAddBlock('2025-06-15')
    })

    expect(resolvers).toHaveLength(1)

    await act(async () => {
      resolvers[0]?.(createdBlock('PEXIST', 1))
      await Promise.all([p1, p2])
    })

    const createBlockCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_block')
    expect(createBlockCalls).toHaveLength(1)

    // Answered, it holds back no later press.
    act(() => void result.current.handleAddBlock('2025-06-15'))
    expect(resolvers).toHaveLength(2)
  })

  // The hook set focus via a raw `useBlockStore.setState({
  // focusedBlockId })` partial, which left `selectedBlockIds` /
  // `selectionAnchorId` / `selectionFocusId` untouched. That breaks the
  // #2465 focus/selection mutual-exclusivity invariant: after this, the
  // store could hold BOTH a non-null focus AND a non-empty selection —
  // reachable in journal weekly/monthly views by multi-selecting blocks in
  // one day's tree, then pressing "Add block" for another day.
  it('routes focus through setFocused so the #2465 focus/selection invariant holds', async () => {
    // Simulate a pre-existing block-select-mode selection from another
    // day's tree.
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: ['OTHER_A', 'OTHER_B'],
      selectionAnchorId: 'OTHER_A',
      selectionFocusId: 'OTHER_B',
    })

    stubInvoke({ create_block: () => createdBlock('PEXIST', 1) })

    const { result } = setup(new Map([['2025-06-15', 'PEXIST']]))

    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    const state = useBlockStore.getState()
    expect(state.focusedBlockId).toBe('B1')
    // setFocused clears selection atomically — a raw setState partial
    // would have left the stale multi-select from the other day intact.
    expect(state.selectedBlockIds).toEqual([])
    expect(state.selectionAnchorId).toBeNull()
    expect(state.selectionFocusId).toBeNull()
  })

  // The day is on screen as soon as its page is announced, with a first line to write in.
  it('leaves the caret in the line written in while it asks for the first block', async () => {
    mountDay([makeBlock({ id: 'SECOND_LINE' })], 'PNEW')
    stubInvoke({
      create_page_in_space: () => 'PNEW',
      first_child_for_blocks: () => {
        useBlockStore.getState().setFocused('SECOND_LINE')
        return { PNEW: makeBlockRow({ id: 'FIRST_LINE', parent_id: 'PNEW' }) }
      },
      query_by_property: () => NO_TEMPLATE,
    })
    const { result } = setup()

    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    expect(useBlockStore.getState().focusedBlockId).toBe('SECOND_LINE')
  })

  it('puts the caret in the later of two days added before the first answered', async () => {
    const pages = [deferred<string>(), deferred<string>()]
    const answers = pages.map((page) => page.promise)
    stubInvoke({
      create_page_in_space: () => answers.shift(),
      first_child_for_blocks: () => ({
        MON: makeBlockRow({ id: 'MON_LINE', parent_id: 'MON' }),
        TUE: makeBlockRow({ id: 'TUE_LINE', parent_id: 'TUE' }),
      }),
      query_by_property: () => NO_TEMPLATE,
    })
    const { result } = setup()

    await act(async () => {
      const added = [
        result.current.handleAddBlock('2025-06-16'),
        result.current.handleAddBlock('2025-06-17'),
      ]
      pages[0]?.resolve('MON')
      await added[0]
      pages[1]?.resolve('TUE')
      await added[1]
    })

    expect(useBlockStore.getState().focusedBlockId).toBe('TUE_LINE')
  })

  it('routes template-seeded focus through setFocused too', async () => {
    useBlockStore.setState({
      focusedBlockId: null,
      selectedBlockIds: ['OTHER_A'],
      selectionAnchorId: 'OTHER_A',
      selectionFocusId: 'OTHER_A',
    })

    stubInvoke({
      create_page_in_space: () => 'PNEW',
      first_child_for_blocks: () => ({ PNEW: makeBlockRow({ id: 'ID1', parent_id: 'PNEW' }) }),
      query_by_property: () => NO_TEMPLATE,
    })

    const { result } = setup()

    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    const state = useBlockStore.getState()
    expect(state.focusedBlockId).toBe('ID1')
    expect(state.selectedBlockIds).toEqual([])
    expect(state.selectionAnchorId).toBeNull()
    expect(state.selectionFocusId).toBeNull()
  })
})

describe('useJournalBlockCreation — the caret in a templated day', () => {
  const row = (id: string, content: string, parent: string, position: number) =>
    makeBlockRow({ id, content, parent_id: parent, position })

  /** A template whose third line, nested and after a blank one, is `line`, and whose second `heading`; and the day made of it. */
  async function createDay(line: string, heading = '## Notes'): Promise<void> {
    const subtree = (blocks: BlockRow[]) => ({ blocks, truncated: false, total: blocks.length })
    stubInvoke({
      create_page_in_space: () => 'PNEW',
      first_child_for_blocks: () => ({ PNEW: row('D1', '', 'PNEW', 1) }),
      query_by_property: () => ({
        ...NO_TEMPLATE,
        items: [makeBlockRow({ id: 'TPL', block_type: 'page', content: 'Daily note' })],
      }),
      load_page_subtree: (args) =>
        args['rootBlockId'] === 'TPL'
          ? subtree([
              row('T1', '', 'TPL', 1),
              row('T2', heading, 'TPL', 2),
              row('T3', line, 'T2', 1),
            ])
          : subtree([
              row('D3', '', 'D2', 1),
              row('D1', '', 'PNEW', 1),
              row('D2', '## Notes', 'PNEW', 2),
            ]),
    })
    const { result } = setup()
    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })
  }

  it('goes to the block the template marks with {{cursor}}', async () => {
    await createDay('{{cursor}}')
    expect(useBlockStore.getState().focusedBlockId).toBe('D3')
  })

  it('goes to the second block when the template marks that', async () => {
    await createDay('', '## Notes {{cursor}}')
    expect(useBlockStore.getState().focusedBlockId).toBe('D2')
  })

  it('goes to the first block when the template cannot be read', async () => {
    stubInvoke({
      create_page_in_space: () => 'PNEW',
      first_child_for_blocks: () => ({ PNEW: row('D1', '', 'PNEW', 1) }),
      query_by_property: () => ({
        ...NO_TEMPLATE,
        items: [makeBlockRow({ id: 'TPL', block_type: 'page', content: 'Daily note' })],
      }),
      load_page_subtree: () => Promise.reject(new Error('backend down')),
    })
    const { result } = setup()
    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })
    expect(useBlockStore.getState().focusedBlockId).toBe('D1')
  })

  it('a space without a template reports no fault', async () => {
    const warned = vi.spyOn(logger, 'warn')
    stubInvoke({ query_by_property: () => NO_TEMPLATE })
    await expect(
      templateCaretBlock('PNEW', '2025-06-15', row('D1', '', 'PNEW', 1), 'SPACE_TEST'),
    ).resolves.toBe('D1')
    expect(warned).not.toHaveBeenCalled()
    warned.mockRestore()
  })

  it('goes to the first block when the template marks none', async () => {
    await createDay('')
    expect(useBlockStore.getState().focusedBlockId).toBe('D1')
  })
})

describe('useJournalBlockCreation — blank last block', () => {
  const blank = makeBlock({ id: 'BLANK', content: '', parent_id: 'PEXIST', page_id: 'PEXIST' })

  /** The id of the block added to the day beside `existing`, which the store holds. */
  function addedBlockId(existing: string): string | undefined {
    return getPageStore('PEXIST')
      ?.getState()
      .blocks.find((b) => b.id !== existing)?.id
  }

  it('focuses an unfocused blank last block instead of creating another', async () => {
    stubInvoke({ create_block: () => createdBlock('PEXIST', 1) })
    mountDay([blank])
    const { result } = setup(new Map([['2025-06-15', 'PEXIST']]))

    await act(async () => {
      expect(await result.current.handleAddBlock('2025-06-15')).toBe(true)
    })

    expect(useBlockStore.getState().focusedBlockId).toBe('BLANK')
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_block')).toHaveLength(0)
  })

  it('creates a block when the blank last block is the focused one', async () => {
    stubInvoke({
      create_block: () => createdBlock('PEXIST', 1),
      load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
    })
    mountDay([blank])
    useBlockStore.getState().setFocused('BLANK')
    const { result } = setup(new Map([['2025-06-15', 'PEXIST']]))

    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    expect(useBlockStore.getState().focusedBlockId).toBe(addedBlockId('BLANK'))
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_block')).toHaveLength(1)
  })

  it('creates a block when the last block holds text', async () => {
    stubInvoke({
      create_block: () => createdBlock('PEXIST', 1),
      load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
    })
    mountDay([{ ...blank, content: 'words' }])
    const { result } = setup(new Map([['2025-06-15', 'PEXIST']]))

    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    expect(useBlockStore.getState().focusedBlockId).toBe(addedBlockId('BLANK'))
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_block')).toHaveLength(1)
  })

  it('focuses the new block before the create answers', async () => {
    // Never answers: keys typed meanwhile go to the focused block.
    stubInvoke({ create_block: () => new Promise(() => undefined) })
    mountDay([{ ...blank, content: 'words' }])
    useBlockStore.getState().setFocused('BLANK')
    const { result } = setup(new Map([['2025-06-15', 'PEXIST']]))

    await act(async () => {
      void result.current.handleAddBlock('2025-06-15')
    })

    expect(useBlockStore.getState().focusedBlockId).toBe(addedBlockId('BLANK'))
  })

  it('adds the next block while the create of one written in is out', async () => {
    stubInvoke({ create_block: () => new Promise(() => undefined) })
    mountDay([{ ...blank, content: 'words' }])
    const { result } = setup(new Map([['2025-06-15', 'PEXIST']]))
    const blocks = () => getPageStore('PEXIST')?.getState().blocks ?? []

    await act(async () => {
      void result.current.handleAddBlock('2025-06-15')
    })
    const added = addedBlockId('BLANK')
    // Still blank, it is the one a second press asks for.
    await act(async () => {
      expect(await result.current.handleAddBlock('2025-06-15')).toBe(false)
    })
    expect(blocks()).toHaveLength(2)

    await act(async () => {
      getPageStore('PEXIST')?.setState({
        blocks: [blocks()[0] as FlatBlock, { ...blank, id: added as string, content: 'second' }],
      })
      void result.current.handleAddBlock('2025-06-15')
    })
    expect(blocks()).toHaveLength(3)
    expect(useBlockStore.getState().focusedBlockId).toBe(blocks().at(-1)?.id)
  })

  it.each([
    { holds: 'spaces', content: '  ', adds: false },
    { holds: 'nothing yet', content: null, adds: false },
    { holds: 'text', content: 'second', adds: true },
  ])('a second press beside a block being added that holds $holds: $adds', async (example) => {
    stubInvoke({ create_block: () => new Promise(() => undefined) })
    mountDay([
      { ...blank, id: 'FIRST', content: 'one' },
      { ...blank, content: example.adds ? '' : 'two' },
    ])
    useBlockStore.getState().setFocused('BLANK')
    const { result } = setup(new Map([['2025-06-15', 'PEXIST']]))
    const store = getPageStore('PEXIST')
    const blocks = () => store?.getState().blocks ?? []
    await act(async () => {
      void result.current.handleAddBlock('2025-06-15')
    })
    expect(blocks()).toHaveLength(3)

    await act(async () => {
      store?.setState({
        blocks: [
          ...blocks().slice(0, 2),
          { ...blank, id: blocks()[2]?.id as string, content: example.content },
        ],
      })
      void result.current.handleAddBlock('2025-06-15')
    })
    expect(blocks()).toHaveLength(example.adds ? 4 : 3)
  })

  it('adds a block below the blank one Enter made while the first create is out', async () => {
    stubInvoke({ create_block: () => new Promise(() => undefined) })
    mountDay([{ ...blank, content: 'words' }])
    const { result } = setup(new Map([['2025-06-15', 'PEXIST']]))
    const store = getPageStore('PEXIST')
    const blocks = () => store?.getState().blocks ?? []
    await act(async () => {
      void result.current.handleAddBlock('2025-06-15')
    })
    act(() => {
      store?.setState({ blocks: [...blocks(), { ...blank, id: 'BY_ENTER' }] })
      useBlockStore.getState().setFocused('BY_ENTER')
    })

    await act(async () => {
      void result.current.handleAddBlock('2025-06-15')
    })
    expect(blocks()).toHaveLength(4)
    expect(useBlockStore.getState().focusedBlockId).toBe(blocks().at(-1)?.id)
  })

  it('reads the block being added in the editor open on it', async () => {
    stubInvoke({ create_block: () => new Promise(() => undefined) })
    mountDay([{ ...blank, content: 'words' }])
    const { result } = setup(new Map([['2025-06-15', 'PEXIST']]))
    const blocks = () => getPageStore('PEXIST')?.getState().blocks ?? []
    await act(async () => {
      void result.current.handleAddBlock('2025-06-15')
    })
    const editor = { isDestroyed: false, on: vi.fn(), off: vi.fn() } as unknown as Editor
    setActiveEditor(editor, {
      activeBlockId: addedBlockId('BLANK') as string,
      getMarkdown: () => 'typed',
    } as unknown as Parameters<typeof setActiveEditor>[1])
    await act(async () => {
      void result.current.handleAddBlock('2025-06-15')
    })
    setActiveEditor(null)
    expect(blocks()).toHaveLength(3)
  })

  it('returns focus to the block being edited when the create fails', async () => {
    stubInvoke({
      create_block: () => Promise.reject(new Error('backend error')),
      load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
    })
    mountDay([{ ...blank, content: 'words' }])
    useBlockStore.getState().setFocused('BLANK')
    const { result } = setup(new Map([['2025-06-15', 'PEXIST']]))

    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    expect(useBlockStore.getState().focusedBlockId).toBe('BLANK')
  })

  // A new day's BlockTree is still creating its first block when "Add block" is
  // pressed: typing began in that block, then the caret jumped to a second one.
  it('takes the first block the day is still creating instead of adding a second', async () => {
    stubInvoke({
      create_block: () => createdBlock('PEXIST', 1),
      load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
    })
    mountDay([])
    let seeded: (id: string | null) => void = () => undefined
    const store = getPageStore('PEXIST')
    act(() => store?.setState({ seeding: new Promise((resolve) => (seeded = resolve)) }))
    const { result } = setup(new Map([['2025-06-15', 'PEXIST']]))

    let added: Promise<boolean> = Promise.resolve(false)
    act(() => {
      added = result.current.handleAddBlock('2025-06-15')
    })
    await act(async () => {
      seeded('SEED')
      expect(await added).toBe(true)
    })

    expect(useBlockStore.getState().focusedBlockId).toBe('SEED')
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_block')).toHaveLength(0)
  })

  it('adds a block when the first block the day was creating never arrived', async () => {
    stubInvoke({
      create_block: () => createdBlock('PEXIST', 1),
      load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
    })
    mountDay([])
    act(() => getPageStore('PEXIST')?.setState({ seeding: Promise.resolve(null) }))
    const { result } = setup(new Map([['2025-06-15', 'PEXIST']]))

    await act(async () => {
      await result.current.handleAddBlock('2025-06-15')
    })

    expect(useBlockStore.getState().focusedBlockId).toBe('B1')
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'create_block')).toHaveLength(1)
  })
})

describe('useJournalBlockCreation — journal template page', () => {
  const SPACE = 'SPACE_PERSONAL'
  const DATE = '2031-01-02'

  beforeEach(async () => {
    seedBlocks()
    useSpaceStore.setState({
      currentSpaceId: SPACE,
      availableSpaces: [{ id: SPACE, name: 'Personal', accent_color: null }],
      isReady: true,
    })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  })

  async function seedJournalTemplate(): Promise<string> {
    const templateId = unwrap(await commands.createPageInSpace(null, 'Daily template', SPACE))
    unwrap(
      await commands.setProperty(templateId, 'journal-template', {
        value_text: 'true',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      }),
    )
    return templateId
  }

  // The text template this replaced flattened every line to the top
  // level; the page template must keep its nesting.
  it("copies the template page's nested blocks into a new journal page", async () => {
    const templateId = await seedJournalTemplate()
    const notes = await createBlock({
      blockType: 'content',
      content: 'Notes',
      parentId: templateId,
      spaceId: 'SPACE_TEST',
    })
    await createBlock({
      blockType: 'content',
      content: 'nested idea',
      parentId: notes.id,
      spaceId: 'SPACE_TEST',
    })

    const { result } = setup()
    await act(async () => {
      await result.current.handleAddBlock(DATE)
    })

    const journalPageId = result.current.createdPages.get(DATE)
    if (journalPageId == null) throw new Error('no journal page was created')
    const { blocks } = unwrap(
      await commands.loadPageSubtree(journalPageId, { kind: 'active', space_id: SPACE }),
    )
    const copiedNotes = blocks.find((b) => b.content === 'Notes')
    const copiedNested = blocks.find((b) => b.content === 'nested idea')
    expect(copiedNotes?.parent_id).toBe(journalPageId)
    expect(copiedNested?.parent_id).toBe(copiedNotes?.id)
  })

  // The backend copies the template when it creates the day; the
  // hook renders that day and must not insert the template a second time.
  it('renders a backend-created day once, variables expanded, and focuses its first block', async () => {
    const templateId = await seedJournalTemplate()
    await createBlock({
      blockType: 'content',
      content: 'Notes for <% page title %>',
      parentId: templateId,
      spaceId: 'SPACE_TEST',
    })
    await createBlock({
      blockType: 'content',
      content: 'Later',
      parentId: templateId,
      spaceId: 'SPACE_TEST',
    })

    const { result } = setup()
    await act(async () => {
      await result.current.handleAddBlock(DATE)
    })

    const journalPageId = result.current.createdPages.get(DATE)
    if (journalPageId == null) throw new Error('no journal page was created')
    const { blocks } = unwrap(
      await commands.loadPageSubtree(journalPageId, { kind: 'active', space_id: SPACE }),
    )
    expect(blocks.map((b) => b.content)).toEqual(['Notes for 2031-01-02', 'Later'])
    const first = blocks[0]
    expect(useBlockStore.getState().focusedBlockId).toBe(first?.id)
  })
})
