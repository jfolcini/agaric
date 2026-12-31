import { invoke } from '@tauri-apps/api/core'
import { act, renderHook } from '@testing-library/react'
import type { TFunction } from 'i18next'
import { createElement, type ReactNode } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { makeBlock, makeBlockRow } from '@/__tests__/fixtures'
import {
  type CommandReturns,
  deferred,
  stubInvoke,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import { useBlockDatePicker } from '@/components/block-tree/use-block-date-picker'
import { announce } from '@/lib/announcer'
import type { OpRef } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { createPageBlockStore, PageBlockContext, type PageBlockState } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'
import { undoHolds } from '@/stores/undo-holds'

vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))

const mockedInvoke = vi.mocked(invoke)

let pageStore: StoreApi<PageBlockState>
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(PageBlockContext.Provider, { value: pageStore }, children)

const originalOnNewAction = useUndoStore.getState().onNewAction
const originalSpaceState = useSpaceStore.getState()
afterEach(() => {
  useUndoStore.setState({
    ...useUndoStore.getState(),
    onNewAction: originalOnNewAction,
    pages: new Map(),
  })
  useSpaceStore.setState(originalSpaceState)
})

function makeDefaultParams(overrides?: Partial<Parameters<typeof useBlockDatePicker>[0]>) {
  return {
    focusedBlockId: 'BLOCK_1' as string | null,
    rootParentId: 'PAGE_1' as string | null,
    pageStore,
    rovingEditor: { editor: null, activeBlockId: 'BLOCK_1' } as {
      editor: null
      activeBlockId: string
    },
    // The hook is handed `useBlockResolve().registerCreatedPage`,
    // not `pagesListRef`. It has no way to reach the picker cache except
    // through this callback, which is where the generation bump and the
    // "only append into an already-filled cache" guard live
    // (`recordCreatedRow`). The invariants themselves are pinned in
    // `use-block-resolve.test.ts`; these tests pin that this site uses it.
    registerCreatedPage: vi.fn() as (row: { id: string; title: string }) => void,
    t: vi.fn((key: string) => key) as unknown as TFunction,
    ...overrides,
  }
}

const DATE_REF: OpRef = { device_id: 'dev1', seq: 5 }

/** The row `set_due_date` and `set_scheduled_date` echo back. */
const datedRow = (args: Record<string, unknown>): CommandReturns['set_due_date'] => ({
  ...makeBlockRow({ id: args['blockId'] as string }),
  op_refs: [DATE_REF],
})

/**
 * The commands the four mode handlers can reach, each answering what its
 * binding declares; a test overrides the one it is about. Anything else the
 * hook fires fails by name instead of resolving `undefined`.
 *
 * `set_property` (repeat-until mode) resolves a `WithOps` envelope, so
 * the default carries refs and the undo-ref capture path is exercised.
 */
function stubDatePickerInvoke(overrides: TypedInvokeHandlers = {}): void {
  stubInvoke(mockedInvoke, {
    set_due_date: datedRow,
    set_scheduled_date: datedRow,
    set_property: (args) => ({
      op_refs: [{ device_id: 'dev1', seq: 11 }],
      ...makeBlockRow({ id: args['blockId'] as string }),
    }),
    get_journal_page_by_date: () => null,
    resolve_page_title: (args) => ({ title: args['title'] as string, page_id: null }),
    create_page_in_space: () => 'DATE_PAGE_1',
    ...overrides,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  stubDatePickerInvoke()
  pageStore = createPageBlockStore('PAGE_1')
  pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1' })] })
  // `handleDateMode` now routes through `createPageInSpace`,
  // which reads `currentSpaceId` from the space store. Seed a deterministic
  // active space so the date-mode flow has a target.
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
})

describe('useBlockDatePicker initial state', () => {
  it('returns datePickerOpen as false', () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    expect(result.current.datePickerOpen).toBe(false)
  })

  it('returns datePickerMode as date', () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    expect(result.current.datePickerMode).toBe('date')
  })

  it('returns datePickerCursorPos as undefined ref', () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    expect(result.current.datePickerCursorPos.current).toBeUndefined()
  })
})

describe('useBlockDatePicker setters', () => {
  it('setDatePickerOpen toggles open state', () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.setDatePickerOpen(true)
    })
    expect(result.current.datePickerOpen).toBe(true)

    act(() => {
      result.current.setDatePickerOpen(false)
    })
    expect(result.current.datePickerOpen).toBe(false)
  })

  it('setDatePickerMode changes mode', () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.setDatePickerMode('due')
    })
    expect(result.current.datePickerMode).toBe('due')

    act(() => {
      result.current.setDatePickerMode('schedule')
    })
    expect(result.current.datePickerMode).toBe('schedule')
  })
})

describe('useBlockDatePicker handleDatePick — due mode', () => {
  it('sets due date on focused block', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.setDatePickerMode('due')
    })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 0, 15))
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_due_date', {
      blockId: 'BLOCK_1',
      date: '2025-01-15',
    })
  })

  it('updates block store with due_date', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.setDatePickerMode('due')
    })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 5, 1))
    })

    const block = pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')
    expect(block?.due_date).toBe('2025-06-01')
  })

  it('closes the date picker', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.setDatePickerOpen(true)
      result.current.setDatePickerMode('due')
    })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 0, 1))
    })

    expect(result.current.datePickerOpen).toBe(false)
  })

  it('shows error toast on failure', async () => {
    stubDatePickerInvoke({
      set_due_date: () => {
        throw new Error('fail')
      },
    })
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.setDatePickerMode('due')
    })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 0, 1))
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.setDueDateFailed')
  })

  it('does nothing when focusedBlockId is null', async () => {
    const params = makeDefaultParams({ focusedBlockId: null })
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.setDatePickerMode('due')
    })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 0, 1))
    })

    expect(mockedInvoke).not.toHaveBeenCalled()
  })
})

describe('useBlockDatePicker handleDatePick — schedule mode', () => {
  it('sets scheduled date on focused block', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.setDatePickerMode('schedule')
    })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 2, 10))
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_scheduled_date', {
      blockId: 'BLOCK_1',
      date: '2025-03-10',
    })
  })

  it('announces scheduled date', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.setDatePickerMode('schedule')
    })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 2, 10))
    })

    expect(vi.mocked(announce)).toHaveBeenCalledWith('announce.scheduledDateSet')
  })
})

// A date chip keeps focus where it was, so the picker it opens must write the
// chip's own block, not the focused one.
describe('useBlockDatePicker opened from a date chip', () => {
  beforeEach(() => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1' }), makeBlock({ id: 'BLOCK_2' })] })
  })

  it("writes the picked date to the chip's block, not the focused one", async () => {
    const params = makeDefaultParams({ focusedBlockId: 'BLOCK_1' })
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.openDatePickerFor('BLOCK_2', 'due')
    })
    expect(result.current.datePickerOpen).toBe(true)
    expect(result.current.datePickerMode).toBe('due')

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 0, 15))
    })

    const dueDates = pageStore.getState().blocks.map((b) => [b.id, b.due_date])
    expect(dueDates).toEqual([
      ['BLOCK_1', null],
      ['BLOCK_2', '2025-01-15'],
    ])
  })

  it('stands beside the chip, which pressed again closes it', () => {
    const { result } = renderHook(() => useBlockDatePicker(makeDefaultParams()), { wrapper })
    const [chip, other] = [document.createElement('button'), document.createElement('button')]

    act(() => result.current.openDatePickerFor('BLOCK_2', 'due', chip))
    expect(result.current.datePickerAnchor).toBe(chip)
    act(() => result.current.openDatePickerFor('BLOCK_2', 'schedule', other))
    expect(result.current.datePickerAnchor).toBe(other)
    act(() => result.current.openDatePickerFor('BLOCK_2', 'schedule', other))
    expect(result.current.datePickerOpen).toBe(false)
    expect(result.current.datePickerAnchor).toBeNull()
  })

  it("sets a block's due date without the picker", async () => {
    const { result } = renderHook(() => useBlockDatePicker(makeDefaultParams()), { wrapper })
    const due = () => pageStore.getState().blocks.map((b) => b.due_date)

    await act(() => result.current.setDueDate('BLOCK_2', '2025-01-15'))
    expect(due()).toEqual([null, '2025-01-15'])
    await act(() => result.current.setDueDate('BLOCK_2', null))
    expect(due()).toEqual([null, null])
    expect(result.current.datePickerOpen).toBe(false)
  })

  it("forgets the chip's block once the picker closes", async () => {
    const params = makeDefaultParams({ focusedBlockId: 'BLOCK_1' })
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.openDatePickerFor('BLOCK_2', 'schedule')
    })
    act(() => {
      result.current.setDatePickerOpen(false)
    })
    // The toolbar's "Set scheduled date" opens it next, for the focused block.
    act(() => {
      result.current.setDatePickerOpen(true)
    })
    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 2, 10))
    })

    const scheduled = pageStore.getState().blocks.map((b) => [b.id, b.scheduled_date])
    expect(scheduled).toEqual([
      ['BLOCK_1', '2025-03-10'],
      ['BLOCK_2', null],
    ])
  })
})

// The picker shows the date it edits and can clear it.
describe('useBlockDatePicker on a date the block has', () => {
  beforeEach(() => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'BLOCK_1', due_date: '2027-01-01', scheduled_date: '2027-01-02' }),
        makeBlock({ id: 'BLOCK_2', due_date: '2027-02-12', scheduled_date: '2027-03-04' }),
      ],
    })
  })

  it.each([
    ['due', '2027-02-12'],
    ['schedule', '2027-03-04'],
  ] as const)("reads the chip's block's %s date while open", (mode, date) => {
    const params = makeDefaultParams({ focusedBlockId: 'BLOCK_1' })
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    expect(result.current.datePickerValue).toBeNull()
    act(() => {
      result.current.openDatePickerFor('BLOCK_2', mode)
    })
    expect(result.current.datePickerValue).toBe(date)
  })

  it('reads no date when it links a date page', () => {
    const params = makeDefaultParams({ focusedBlockId: 'BLOCK_1' })
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.setDatePickerMode('date')
      result.current.setDatePickerOpen(true)
    })
    expect(result.current.datePickerValue).toBeNull()
  })

  it.each([
    ['due', 'set_due_date', 'due_date'],
    ['schedule', 'set_scheduled_date', 'scheduled_date'],
  ] as const)(
    "clears the chip's block's %s date, closes, and records an undo step",
    async (mode, command, column) => {
      const onNewAction = vi.fn()
      useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })
      const params = makeDefaultParams({ focusedBlockId: 'BLOCK_1' })
      const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

      act(() => {
        result.current.openDatePickerFor('BLOCK_2', mode)
      })
      await act(async () => {
        await result.current.clearPickerDate()
      })

      expect(mockedInvoke).toHaveBeenCalledWith(command, { blockId: 'BLOCK_2', date: null })
      const dates = pageStore.getState().blocks.map((b) => [b.id, b[column]])
      expect(dates).toEqual([
        ['BLOCK_1', column === 'due_date' ? '2027-01-01' : '2027-01-02'],
        ['BLOCK_2', null],
      ])
      expect(result.current.datePickerOpen).toBe(false)
      expect(onNewAction).toHaveBeenCalledExactlyOnceWith('PAGE_1', [DATE_REF])
      expect(vi.mocked(announce)).toHaveBeenCalledWith('announce.dateCleared')
    },
  )

  it.each([
    ['due', 'due_date'],
    ['schedule', 'scheduled_date'],
  ] as const)(
    'sets and clears the %s date of several blocks, each as one step',
    async (mode, column) => {
      const refs = [{ device_id: 'DEV', seq: 1 }]
      stubDatePickerInvoke({ set_property_batch: () => ({ updated: 2, op_refs: refs }) })
      const onNewAction = vi.fn()
      useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })
      pageStore.setState({
        blocks: ['BLOCK_1', 'BLOCK_2', 'BLOCK_3'].map((id) =>
          makeBlock({ id, [column]: id === 'BLOCK_1' ? '2027-02-12' : null }),
        ),
      })
      const params = makeDefaultParams({ focusedBlockId: 'BLOCK_3' })
      const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })
      const dates = () => pageStore.getState().blocks.map((b) => b[column])

      act(() => result.current.openDatePickerFor(['BLOCK_1', 'BLOCK_2'], mode))
      // No day of theirs is selected in the picker, which offers Clear all the same.
      expect(result.current.datePickerValue).toBeNull()
      expect(result.current.datePickerCount).toBe(2)
      await act(async () => result.current.handleDatePick(new Date(2027, 2, 10)))
      expect(dates()).toEqual(['2027-03-10', '2027-03-10', null])
      expect(onNewAction).toHaveBeenCalledExactlyOnceWith('PAGE_1', refs)

      act(() => result.current.openDatePickerFor(['BLOCK_1', 'BLOCK_2'], mode))
      await act(async () => result.current.clearPickerDate())
      expect(dates()).toEqual([null, null, null])
      expect(onNewAction).toHaveBeenCalledTimes(2)
    },
  )

  it('keeps the date and reports when clearing fails', async () => {
    stubDatePickerInvoke({
      set_due_date: () => {
        throw new Error('fail')
      },
    })
    const params = makeDefaultParams({ focusedBlockId: 'BLOCK_1' })
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.openDatePickerFor('BLOCK_2', 'due')
    })
    await act(async () => {
      await result.current.clearPickerDate()
    })

    expect(pageStore.getState().blocks.find((b) => b.id === 'BLOCK_2')?.due_date).toBe('2027-02-12')
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.setDueDateFailed')
  })
})

describe('useBlockDatePicker handleDatePick — repeat-until mode', () => {
  it('sets repeat-until property', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.setDatePickerMode('repeat-until')
    })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 11, 31))
    })

    expect(mockedInvoke).toHaveBeenCalledWith(
      'set_property',
      expect.objectContaining({
        blockId: 'BLOCK_1',
        key: 'repeat-until',
        value: expect.objectContaining({ value_date: '2025-12-31' }),
      }),
    )
  })

  it('shows success toast', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.setDatePickerMode('repeat-until')
    })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 0, 1))
    })

    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('blockTree.repeatUntilMessage')
  })
})

describe('useBlockDatePicker handleDatePick — date mode', () => {
  it('creates date page when none exists', async () => {
    // The defaults are the "no existing page" case: `get_journal_page_by_date`
    // answers null, `resolve_page_title` no page for the legacy title, and
    // `create_page_in_space` the new page's ULID as a plain String contract.
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 0, 15))
    })

    expect(mockedInvoke).toHaveBeenCalledWith(
      'get_journal_page_by_date',
      expect.objectContaining({
        date: '2025-01-15',
        scope: { kind: 'active', space_id: 'SPACE_TEST' },
      }),
    )
    // Date pages route through `create_page_in_space` so
    // they own a `space` property and surface in PageBrowser. The
    // legacy `create_block(blockType: 'page')` path is no longer used.
    expect(mockedInvoke).toHaveBeenCalledWith(
      'create_page_in_space',
      expect.objectContaining({
        content: '2025-01-15',
        spaceId: 'SPACE_TEST',
      }),
    )
    // Negative: ensure the legacy bypass path is NOT taken.
    const legacyCalls = mockedInvoke.mock.calls.filter(
      ([cmd, args]) =>
        cmd === 'create_block' &&
        (args as { blockType?: string } | undefined)?.blockType === 'page',
    )
    expect(legacyCalls).toHaveLength(0)
  })

  it('uses existing date page if found', async () => {
    stubDatePickerInvoke({
      get_journal_page_by_date: () =>
        makeBlockRow({ id: 'EXISTING_PAGE', block_type: 'page', content: '2025-01-15' }),
    })
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 0, 15))
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith('create_page_in_space', expect.anything())
    expect(mockedInvoke).not.toHaveBeenCalledWith('create_block', expect.anything())
  })

  // HandleDateMode used to throw/await with no catch anywhere in the
  // chain (BlockTree's onSelect drops the promise), so any failure became an
  // unhandled promise rejection with the picker silently closed. It now owns
  // its error path like the other mode handlers.
  it('shows error toast when looking up the date page fails (no unhandled rejection)', async () => {
    stubDatePickerInvoke({
      get_journal_page_by_date: () => {
        throw new Error('lookup failed')
      },
    })
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    await act(async () => {
      // Must resolve (not reject) — the caller drops the promise.
      await result.current.handleDatePick(new Date(2025, 0, 15))
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.insertDateLinkFailed')
  })

  it('shows error toast when creating the date page fails', async () => {
    stubDatePickerInvoke({
      create_page_in_space: () => {
        throw new Error('create failed')
      },
    })
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 0, 15))
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.insertDateLinkFailed')
  })

  it('shows error toast when no space is active instead of throwing', async () => {
    useSpaceStore.setState({ currentSpaceId: null })
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 0, 15))
    })

    expect(mockedInvoke).not.toHaveBeenCalled()
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.insertDateLinkFailed')
  })

  // This used to append to a `pagesListRef` passed straight in, and
  // so was the one creation site carrying neither the generation bump nor
  // the empty-cache guard. It reports the create instead; everything that
  // makes the append correct is `recordCreatedRow`'s.
  it('hands the created date page to registerCreatedPage (#4319)', async () => {
    stubDatePickerInvoke({ create_page_in_space: () => 'NEW_PAGE' })
    const registerCreatedPage = vi.fn()
    const params = makeDefaultParams({ registerCreatedPage })
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 5, 1))
    })

    expect(registerCreatedPage).toHaveBeenCalledTimes(1)
    expect(registerCreatedPage).toHaveBeenCalledWith({
      id: 'NEW_PAGE',
      title: '2025-06-01',
    })
  })

  // The other arm: a create that did not happen must not be reported.
  // Reporting one anyway would bump the shared generation for nothing,
  // aborting whatever page or tag fill was in flight and blanking that
  // picker (see `nameChangeGenerationRef`'s item 5 note).
  it('does not call registerCreatedPage when an existing date page is reused (#4319)', async () => {
    stubDatePickerInvoke({
      get_journal_page_by_date: () =>
        makeBlockRow({ id: 'EXISTING_PAGE', block_type: 'page', content: '2025-06-01' }),
    })
    const registerCreatedPage = vi.fn()
    const params = makeDefaultParams({ registerCreatedPage })
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 5, 1))
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith('create_page_in_space', expect.anything())
    expect(registerCreatedPage).not.toHaveBeenCalled()
  })
})

// A page titled in the pre-ISO `DD/MM/YYYY` form is still the day's
// page, looked up by title only when the day has no journal page.
describe('useBlockDatePicker handleDatePick — the block left before its date page is there', () => {
  // The one editor of the tree, on BLOCK_1 with the caret after "Call Ann".
  function pickOn(
    content: string,
    split: { before: string; after: string } | null,
    selected = false,
  ) {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', content })] })
    const page = deferred<string>()
    stubDatePickerInvoke({
      create_page_in_space: () => page.promise,
      edit_block: (args) => ({
        op_refs: [],
        ...makeBlockRow({ id: args['blockId'] as string, content: args['toText'] as string }),
      }),
    })
    const insertBlockLink = vi.fn()
    const chain = { focus: () => chain, insertBlockLink, run: () => true } as Record<
      string,
      unknown
    >
    insertBlockLink.mockReturnValue(chain)
    const selection = { empty: !selected }
    const rovingEditor = {
      editor: { chain: () => chain, state: { selection } },
      activeBlockId: 'BLOCK_1' as string | null,
      splitAtCaret: vi.fn(() => split && { ...split, atStart: false }),
    }
    const { result } = renderHook(
      () =>
        useBlockDatePicker(
          makeDefaultParams({ rovingEditor: rovingEditor as never }) as Parameters<
            typeof useBlockDatePicker
          >[0],
        ),
      { wrapper },
    )
    const picked = result.current.handleDatePick(new Date(2025, 0, 15))
    return {
      rovingEditor,
      insertBlockLink,
      arrive: () =>
        act(async () => {
          page.resolve('DATE_PAGE_1')
          await picked
        }),
      stored: () => pageStore.getState().blocksById.get('BLOCK_1')?.content,
    }
  }

  it.each([
    ['no block', null],
    ['the next block', 'BLOCK_2'],
  ])('writes the link at the caret of its block when the editor is on %s', async (_, on) => {
    const { rovingEditor, insertBlockLink, arrive, stored } = pickOn('Call Ann about it', {
      before: 'Call Ann ',
      after: 'about it',
    })
    rovingEditor.activeBlockId = on
    await arrive()
    expect(stored()).toBe('Call Ann [[DATE_PAGE_1]]about it')
    expect(insertBlockLink).not.toHaveBeenCalled()
  })

  it('writes it after the text when that has changed since', async () => {
    const { rovingEditor, arrive, stored } = pickOn('Call Ann about the car ', {
      before: 'Call Ann ',
      after: 'about it',
    })
    rovingEditor.activeBlockId = null
    await arrive()
    expect(stored()).toBe('Call Ann about the car [[DATE_PAGE_1]]')
  })

  it('leaves selected words alone until the link replaces them', async () => {
    const { rovingEditor, arrive, stored } = pickOn('Call Ann', { before: '', after: ' Ann' }, true)
    // The split deletes what is selected, and a page that cannot be made puts nothing there.
    expect(rovingEditor.splitAtCaret).not.toHaveBeenCalled()
    rovingEditor.activeBlockId = null
    await arrive()
    expect(stored()).toBe('Call Ann [[DATE_PAGE_1]]')
  })

  it('says so when the block is gone', async () => {
    const { rovingEditor, arrive } = pickOn('', { before: '', after: '' })
    rovingEditor.activeBlockId = null
    pageStore.setState({ blocks: [] })
    await arrive()
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.insertDateLinkFailed')
  })

  it('inserts it in the editor that is still on the block', async () => {
    const { insertBlockLink, arrive, stored } = pickOn('Call Ann ', {
      before: 'Call Ann ',
      after: '',
    })
    await arrive()
    expect(insertBlockLink).toHaveBeenCalledExactlyOnceWith('DATE_PAGE_1')
    expect(stored()).toBe('Call Ann ')
  })
})

describe('useBlockDatePicker handleDatePick — legacy date title', () => {
  const legacyPage = (args: Record<string, unknown>) => ({
    title: args['title'] as string,
    page_id: args['title'] === '01/06/2025' ? 'LEGACY_PAGE' : null,
  })

  it('links the page titled in the legacy form instead of creating one', async () => {
    stubDatePickerInvoke({ resolve_page_title: legacyPage })
    const registerCreatedPage = vi.fn()
    const params = makeDefaultParams({ registerCreatedPage })
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 5, 1))
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith('create_page_in_space', expect.anything())
    expect(registerCreatedPage).not.toHaveBeenCalled()
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
  })

  it('asks for no legacy title when the day has a journal page', async () => {
    stubDatePickerInvoke({
      get_journal_page_by_date: () =>
        makeBlockRow({ id: 'EXISTING_PAGE', block_type: 'page', content: '2025-06-01' }),
      resolve_page_title: legacyPage,
    })
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 5, 1))
    })

    expect(mockedInvoke).toHaveBeenCalledWith('get_journal_page_by_date', expect.anything())
    expect(mockedInvoke).not.toHaveBeenCalledWith('resolve_page_title', expect.anything())
  })

  it('shows error toast when the legacy title lookup fails', async () => {
    stubDatePickerInvoke({
      resolve_page_title: () => {
        throw new Error('lookup failed')
      },
    })
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 5, 1))
    })

    expect(mockedInvoke).not.toHaveBeenCalledWith('create_page_in_space', expect.anything())
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.insertDateLinkFailed')
  })
})

describe('useBlockDatePicker right after Enter', () => {
  it.each([
    ['due', 'set_due_date'],
    ['schedule', 'set_scheduled_date'],
    ['repeat-until', 'set_property'],
  ] as const)(
    '%s waits for the create of its block, and an undo pressed meanwhile for it',
    async (mode, command) => {
      const created = deferred<void>()
      stubDatePickerInvoke({
        create_block: async () => {
          await created.promise
          return { ...makeBlockRow({ id: 'NEW_1', parent_id: 'PAGE_1' }), op_refs: [] }
        },
      })
      const sent = () => mockedInvoke.mock.calls.map(([cmd]) => cmd)
      const create = pageStore.getState().createBelow('BLOCK_1', '', 'NEW_1')
      const { result } = renderHook(
        () => useBlockDatePicker(makeDefaultParams({ focusedBlockId: 'NEW_1' })),
        { wrapper },
      )
      act(() => result.current.setDatePickerMode(mode))

      let picked: Promise<void> | undefined
      act(() => {
        picked = result.current.handleDatePick(new Date(2025, 0, 15))
      })
      expect(sent()).toEqual(['create_block'])
      expect(undoHolds('PAGE_1')).toHaveLength(2)

      created.resolve()
      await act(async () => {
        await Promise.all([create, picked])
      })
      expect(sent()).toEqual(['create_block', command])
      expect(undoHolds('PAGE_1')).toHaveLength(0)
    },
  )
})

describe('useBlockDatePicker undo notifications', () => {
  const onNewActionSpy = vi.fn()

  beforeEach(() => {
    onNewActionSpy.mockClear()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction: onNewActionSpy })
  })

  it('calls onNewAction with the refs after setting due date', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.setDatePickerMode('due')
    })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 0, 1))
    })

    expect(onNewActionSpy).toHaveBeenCalledWith('PAGE_1', [DATE_REF])
  })

  it('repeat-until forwards the set_property op_refs for ref-addressed undo (#2468)', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.setDatePickerMode('repeat-until')
    })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 11, 31))
    })

    // The refs come from the beforeEach `set_property` mock envelope.
    expect(onNewActionSpy).toHaveBeenCalledWith('PAGE_1', [{ device_id: 'dev1', seq: 11 }])
  })

  it('does not call onNewAction when rootParentId is null', async () => {
    const params = makeDefaultParams({ rootParentId: null })
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })

    act(() => {
      result.current.setDatePickerMode('due')
    })

    await act(async () => {
      await result.current.handleDatePick(new Date(2025, 0, 1))
    })

    expect(onNewActionSpy).not.toHaveBeenCalled()
  })
})

describe('useBlockDatePicker says what it did', () => {
  const DATES = { due_date: '2027-01-01', scheduled_date: '2027-01-02' }
  const pick = async (mode: 'due' | 'schedule' | 'repeat-until') => {
    const params = makeDefaultParams({ t: t as unknown as TFunction })
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })
    act(() => result.current.setDatePickerMode(mode))
    await act(() => result.current.handleDatePick(new Date(2025, 2, 10)))
  }
  beforeEach(() => pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', ...DATES })] }))

  it.each([
    ['schedule', 'Scheduled date set to Monday, March 10, 2025'],
    ['due', 'Due date set to Monday, March 10, 2025'],
  ] as const)('names the %s day in words', async (mode, said) => {
    await pick(mode)
    expect(vi.mocked(announce).mock.calls).toEqual([[said]])
  })

  it('names the day a repeat ends', async () => {
    await pick('repeat-until')
    expect(vi.mocked(toast.success).mock.calls[0]?.[0]).toBe(
      t('blockTree.repeatUntilMessage', { date: '2025-03-10' }),
    )
  })

  it.each([
    ['schedule', 'set_scheduled_date', 'blockTree.setScheduledDateFailed'],
    ['repeat-until', 'set_property', 'blockTree.setRepeatEndDateFailed'],
  ] as const)('a refused %s date keeps the old one and says so', async (mode, command, message) => {
    stubDatePickerInvoke({ [command]: () => Promise.reject(new Error('refused')) })
    await pick(mode)
    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(t(message))
    expect(pageStore.getState().blocks[0]).toMatchObject(DATES)
  })
})

it.each(['schedule', 'repeat-until'] as const)(
  'useBlockDatePicker writes no %s date with no block to write it on',
  async (mode) => {
    const params = makeDefaultParams({ focusedBlockId: null })
    const { result } = renderHook(() => useBlockDatePicker(params), { wrapper })
    act(() => result.current.setDatePickerMode(mode))
    await act(() => result.current.handleDatePick(new Date(2025, 0, 1)))
    expect(mockedInvoke).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  },
)
