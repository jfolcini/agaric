import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, renderHook, waitFor } from '@testing-library/react'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { Editor } from '@tiptap/react'
import { format } from 'date-fns'
import { useMemo } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlockRow, makePage } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { openWindowOverPage } from '@/__tests__/helpers/window-over-page'
import {
  __resetCalendarPageDatesForTests,
  useCalendarPageDates,
} from '@/hooks/useCalendarPageDates'
import { useJournalAutoCreate } from '@/hooks/useJournalAutoCreate'
import type { BlockRow } from '@/lib/bindings'
import { getCalendarMonthRange } from '@/lib/date-utils'
import { logger } from '@/lib/logger'
import { useBlockStore } from '@/stores/blocks'
import { useJournalStore } from '@/stores/journal'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

/** What the `get_journal_page_by_date` probe answers with; `null` = no page. */
let journalPageProbe: BlockRow | null = null

beforeEach(() => {
  vi.clearAllMocks()
  // The hook now probes `get_journal_page_by_date` instead of
  // checking an in-memory pageMap. Default to "no page exists" so the
  // existing auto-create assertions still hold without per-test setup.
  journalPageProbe = null
  mockedInvoke.mockImplementation(
    mockInvokeCommands({ get_journal_page_by_date: () => journalPageProbe }),
  )
})

/** Today's date in `YYYY-MM-DD` form — auto-create only fires when
 * `currentDate` matches today (follow-up). */
const todayStr = format(new Date(), 'yyyy-MM-dd')

function makeOptions(overrides: Partial<Parameters<typeof useJournalAutoCreate>[0]> = {}) {
  return {
    loading: false,
    failed: false,
    mode: 'daily',
    currentDate: new Date(),
    spaceId: 'SPACE_TEST',
    createdPages: new Map<string, string>(),
    // A map served from an earlier mount's cache: the probe arm.
    // The fresh-map arm sets `pageMapFetchedThisMount` explicitly.
    pageMap: new Map<string, string>(),
    pageMapFetchedThisMount: false,
    hasJournalTemplate: false as boolean | undefined,
    handleAddBlock: vi.fn(async (_dateStr: string) => true),
    ...overrides,
  }
}

function probeCalls() {
  return mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_journal_page_by_date')
}

describe('useJournalAutoCreate', () => {
  describe('a space with a journal template', () => {
    it('does not create today on arrival: the template shows until the user writes', async () => {
      const opts = makeOptions({ pageMapFetchedThisMount: true, hasJournalTemplate: true })
      renderHook(() => useJournalAutoCreate(opts))
      await Promise.resolve()
      await Promise.resolve()
      expect(opts.handleAddBlock).not.toHaveBeenCalled()
      expect(probeCalls()).toHaveLength(0)
    })

    it('waits for the template lookup, then creates today when there is none', async () => {
      const opts = makeOptions({ pageMapFetchedThisMount: true, hasJournalTemplate: undefined })
      const { rerender } = renderHook((o) => useJournalAutoCreate(o), { initialProps: opts })
      await Promise.resolve()
      await Promise.resolve()
      expect(opts.handleAddBlock).not.toHaveBeenCalled()

      rerender({ ...opts, hasJournalTemplate: false })
      await waitFor(() => {
        expect(opts.handleAddBlock).toHaveBeenCalledWith(todayStr, undefined)
      })
      expect(opts.handleAddBlock).toHaveBeenCalledTimes(1)
    })
  })

  describe('page map fetched by this mount (#5438)', () => {
    it('creates today without probing when the fresh map lacks it', async () => {
      const opts = makeOptions({ pageMapFetchedThisMount: true })
      renderHook(() => useJournalAutoCreate(opts))
      await waitFor(() => {
        expect(opts.handleAddBlock).toHaveBeenCalledWith(todayStr, undefined)
      })
      expect(opts.handleAddBlock).toHaveBeenCalledTimes(1)
      expect(probeCalls()).toHaveLength(0)
    })

    it('neither probes nor creates when the fresh map already has today', async () => {
      const opts = makeOptions({
        pageMapFetchedThisMount: true,
        pageMap: new Map([[todayStr, 'P_TODAY']]),
      })
      renderHook(() => useJournalAutoCreate(opts))
      await Promise.resolve()
      await Promise.resolve()
      expect(opts.handleAddBlock).not.toHaveBeenCalled()
      expect(probeCalls()).toHaveLength(0)
    })

    it('re-probes a map served from an earlier mount, even when it lacks today', async () => {
      const opts = makeOptions({ pageMapFetchedThisMount: false })
      renderHook(() => useJournalAutoCreate(opts))
      await waitFor(() => {
        expect(opts.handleAddBlock).toHaveBeenCalledWith(todayStr, undefined)
      })
      expect(probeCalls()).toHaveLength(1)
    })

    it('hears its key on a Russian keyboard, and not in a chord', async () => {
      const opts = makeOptions({ pageMapFetchedThisMount: true, hasJournalTemplate: true })
      renderHook(() => useJournalAutoCreate(opts))
      const press = (init: KeyboardEventInit) =>
        act(() => {
          document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))
        })
      press({ key: 'n', code: 'KeyN', ctrlKey: true })
      expect(probeCalls()).toHaveLength(0)
      press({ key: 'т', code: 'KeyN' })
      await waitFor(() => {
        expect(opts.handleAddBlock).toHaveBeenCalledTimes(1)
      })
    })

    it('leaves its key alone while a window is over the page', async () => {
      const opts = makeOptions({ pageMapFetchedThisMount: true, hasJournalTemplate: true })
      renderHook(() => useJournalAutoCreate(opts))
      const press = () =>
        act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n' })))
      const { close } = openWindowOverPage()
      press()
      expect(probeCalls()).toHaveLength(0)

      close()
      press()
      await waitFor(() => expect(opts.handleAddBlock).toHaveBeenCalledTimes(1))
    })

    it('a create from the fresh map claims the date, so the shortcut does not create again', async () => {
      const opts = makeOptions({ pageMapFetchedThisMount: true })
      renderHook(() => useJournalAutoCreate(opts))
      await waitFor(() => {
        expect(opts.handleAddBlock).toHaveBeenCalledTimes(1)
      })

      act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      // The shortcut probes (`null` = no page) and then bails on the claim.
      await waitFor(() => {
        expect(probeCalls()).toHaveLength(1)
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(opts.handleAddBlock).toHaveBeenCalledTimes(1)
    })
  })

  // `JournalPage` stays mounted across a space switch or a
  // month change. Either lands in one render where `useCalendarPageDates`
  // still reports the previous key's map with `loading` false; only
  // `fetchedThisMount` says it is not the new key's.
  describe('the page map still describes the previous space or month (#5460)', () => {
    const today = new Date()
    // Another day of today's month: the calendar range is keyed by month.
    const otherDay = new Date(today.getFullYear(), today.getMonth(), today.getDate() === 1 ? 2 : 1)
    const noPages = new Map<string, string>()

    /** `useCalendarPageDates` and `useJournalAutoCreate` wired as `JournalPage` wires them. */
    function useJournalLike(handleAddBlock: (dateStr: string) => Promise<boolean>): void {
      const spaceId = useSpaceStore((s) => s.currentSpaceId)
      const currentDate = useJournalStore((s) => s.currentDate)
      const range = useMemo(() => getCalendarMonthRange(currentDate), [currentDate])
      const { pageMap, loading, fetchedThisMount } = useCalendarPageDates(range)
      useJournalAutoCreate({
        loading,
        failed: false,
        mode: 'daily',
        currentDate,
        spaceId,
        createdPages: noPages,
        pageMap,
        pageMapFetchedThisMount: fetchedThisMount,
        hasJournalTemplate: false,
        handleAddBlock,
      })
    }

    /** Space A has no page for today; whether space B has one is `todayInB`. */
    function stubSpaces(todayInB: boolean): void {
      const spaceOf = (args: Record<string, unknown>) =>
        (args['scope'] as { space_id: string }).space_id
      const bPage = makePage({ id: 'P_B_TODAY', content: todayStr })
      mockedInvoke.mockImplementation(
        mockInvokeCommands({
          list_journal_pages_in_range: (args) =>
            spaceOf(args) === 'SPACE_B' && todayInB ? [bPage] : [],
          get_journal_page_by_date: (args) =>
            spaceOf(args) === 'SPACE_B' && todayInB ? bPage : null,
        }),
      )
    }

    function pageMapFetches(spaceId: string) {
      return mockedInvoke.mock.calls.filter(
        ([cmd, args]) =>
          cmd === 'list_journal_pages_in_range' &&
          (args as { scope: { space_id: string } }).scope.space_id === spaceId,
      )
    }

    beforeEach(() => {
      __resetCalendarPageDatesForTests()
      // The space first: the journal store reconciles its date per space on a switch.
      useSpaceStore.setState({ currentSpaceId: 'SPACE_A', isReady: true })
      useJournalStore.setState({ currentDate: otherDay, currentDateBySpace: {} })
    })

    /** Mount in space A on a day other than today: nothing auto-creates, no probe runs. */
    async function mountInSpaceA(
      handleAddBlock: (dateStr: string) => Promise<boolean>,
    ): Promise<void> {
      renderHook(() => useJournalLike(handleAddBlock))
      await waitFor(() => {
        expect(pageMapFetches('SPACE_A')).toHaveLength(1)
      })
      await act(async () => {})
      expect(handleAddBlock).not.toHaveBeenCalled()
      expect(probeCalls()).toHaveLength(0)
    }

    /** B has no stored date, so the journal store's switch subscriber lands it on today. */
    function switchToSpaceB(): void {
      act(() => {
        useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
      })
      expect(useJournalStore.getState().currentDate.toDateString()).toBe(today.toDateString())
    }

    it('does not create today’s page for the new space when it already has one', async () => {
      stubSpaces(true)
      const handleAddBlock = vi.fn(async (_dateStr: string) => true)
      await mountInSpaceA(handleAddBlock)

      switchToSpaceB()

      // A's map lacks today, and it must not be read as B's answer.
      expect(handleAddBlock).not.toHaveBeenCalled()
      // The decision for B comes from a probe scoped to B, never from A's map.
      await waitFor(() => {
        expect(probeCalls()).toHaveLength(1)
      })
      expect(mockedInvoke).toHaveBeenCalledWith(
        'get_journal_page_by_date',
        expect.objectContaining({
          date: todayStr,
          scope: { kind: 'active', space_id: 'SPACE_B' },
        }),
      )
      // B's own page map has landed and still says: nothing to create.
      await waitFor(() => {
        expect(pageMapFetches('SPACE_B')).toHaveLength(1)
      })
      await act(async () => {})
      expect(handleAddBlock).not.toHaveBeenCalled()
    })

    it('creates today’s page once for the new space when it has none', async () => {
      stubSpaces(false)
      const handleAddBlock = vi.fn(async (_dateStr: string) => true)
      await mountInSpaceA(handleAddBlock)

      switchToSpaceB()

      await waitFor(() => {
        expect(handleAddBlock).toHaveBeenCalledWith(todayStr, undefined)
      })
      // B's fresh map lands after the create: the claim keeps it to one.
      await waitFor(() => {
        expect(pageMapFetches('SPACE_B')).toHaveLength(1)
      })
      await act(async () => {})
      expect(handleAddBlock).toHaveBeenCalledTimes(1)
    })

    it('in the same space, going to today uses the map this mount fetched, without a probe', async () => {
      stubSpaces(false)
      const handleAddBlock = vi.fn(async (_dateStr: string) => true)
      await mountInSpaceA(handleAddBlock)

      act(() => {
        useJournalStore.setState({ currentDate: today })
      })

      await waitFor(() => {
        expect(handleAddBlock).toHaveBeenCalledWith(todayStr, undefined)
      })
      expect(handleAddBlock).toHaveBeenCalledTimes(1)
      expect(probeCalls()).toHaveLength(0)
    })

    it('a month change onto today probes instead of reading the old month’s map', async () => {
      // Space A holds today's page; a grid two months back never lists it.
      const aPage = makePage({ id: 'P_A_TODAY', content: todayStr })
      mockedInvoke.mockImplementation(
        mockInvokeCommands({
          list_journal_pages_in_range: (args) =>
            String(args['startDate']) <= todayStr && todayStr <= String(args['endDate'])
              ? [aPage]
              : [],
          get_journal_page_by_date: () => aPage,
        }),
      )
      useJournalStore.setState({
        currentDate: new Date(today.getFullYear(), today.getMonth() - 2, 15),
      })
      const handleAddBlock = vi.fn(async (_dateStr: string) => true)
      await mountInSpaceA(handleAddBlock)

      act(() => {
        useJournalStore.setState({ currentDate: today })
      })
      // Nor is a letter pressed before the answer a last line under what is there.
      fireEvent.keyDown(document.body, { key: 'W' })

      expect(handleAddBlock).not.toHaveBeenCalled()
      await waitFor(() => {
        expect(probeCalls()).toHaveLength(1)
      })
      // Today's month has landed and lists the page: nothing to create.
      await waitFor(() => {
        expect(pageMapFetches('SPACE_A')).toHaveLength(2)
      })
      await act(async () => {})
      expect(handleAddBlock).not.toHaveBeenCalled()
    })
  })

  it('auto-creates page on mount in daily mode when no page exists for today', async () => {
    const opts = makeOptions()
    renderHook(() => useJournalAutoCreate(opts))
    await waitFor(() => {
      expect(opts.handleAddBlock).toHaveBeenCalledWith(todayStr, undefined)
    })
  })

  it('does not auto-create when currentDate is not today', async () => {
    // Past dates do not auto-create (avoids spam-creating empty pages
    // when the user merely navigates the calendar).
    const opts = makeOptions({ currentDate: new Date(2025, 5, 15) })
    renderHook(() => useJournalAutoCreate(opts))
    // Allow the would-be probe to flush.
    await Promise.resolve()
    await Promise.resolve()
    expect(opts.handleAddBlock).not.toHaveBeenCalled()
    // No probe IPC fires either — the today-check short-circuits early.
    const probes = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_journal_page_by_date')
    expect(probes).toHaveLength(0)
  })

  it('does not auto-create when loading is true', async () => {
    const opts = makeOptions({ loading: true })
    renderHook(() => useJournalAutoCreate(opts))
    await Promise.resolve()
    expect(opts.handleAddBlock).not.toHaveBeenCalled()
  })

  it('does not auto-create when mode is not daily', async () => {
    const opts = makeOptions({ mode: 'weekly' })
    renderHook(() => useJournalAutoCreate(opts))
    await Promise.resolve()
    expect(opts.handleAddBlock).not.toHaveBeenCalled()
  })

  it('does not auto-create when get_journal_page_by_date returns an existing page', async () => {
    journalPageProbe = makePage({ id: 'EXISTING', content: todayStr })
    const opts = makeOptions()
    renderHook(() => useJournalAutoCreate(opts))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'get_journal_page_by_date',
        expect.objectContaining({
          date: todayStr,
          scope: { kind: 'active', space_id: 'SPACE_TEST' },
        }),
      )
    })

    // The probe resolved synchronously after the microtask flush above;
    // give the .then() callback a chance to run before asserting absence.
    await Promise.resolve()
    expect(opts.handleAddBlock).not.toHaveBeenCalled()
  })

  it('does not auto-create when page already exists in createdPages (skips probe)', async () => {
    const opts = makeOptions({
      createdPages: new Map([[todayStr, 'created-page-id']]),
    })
    renderHook(() => useJournalAutoCreate(opts))
    await Promise.resolve()
    expect(opts.handleAddBlock).not.toHaveBeenCalled()
    // The createdPages short-circuit fires before the IPC probe.
    const probes = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_journal_page_by_date')
    expect(probes).toHaveLength(0)
  })

  it('does not auto-create the same date twice', async () => {
    const opts = makeOptions()
    const { rerender } = renderHook(() => useJournalAutoCreate(opts))

    await waitFor(() => {
      expect(opts.handleAddBlock).toHaveBeenCalledTimes(1)
    })

    rerender()
    await Promise.resolve()

    expect(opts.handleAddBlock).toHaveBeenCalledTimes(1)
  })

  it('creates today in a second space, and once in each', async () => {
    const opts = makeOptions({ pageMapFetchedThisMount: true })
    const { result, rerender } = renderHook((props) => useJournalAutoCreate(props), {
      initialProps: opts,
    })
    await waitFor(() => expect(opts.handleAddBlock).toHaveBeenCalledTimes(1))

    rerender({ ...opts, spaceId: 'SPACE_OTHER' })
    await waitFor(() => expect(opts.handleAddBlock).toHaveBeenCalledTimes(2))

    // The shortcut asks about this space, and finds the day claimed in it too.
    const pressEnter = () =>
      act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
    pressEnter()
    await waitFor(() => expect(probeCalls()).toHaveLength(1))
    expect(probeCalls()[0]?.[1]).toMatchObject({ scope: { space_id: 'SPACE_OTHER' } })
    await act(async () => {})
    expect(opts.handleAddBlock).toHaveBeenCalledTimes(2)

    // Its page deleted, the day can be created again; another day's deletion changes nothing.
    act(() => result.current.forgetAutoCreatedPage('2025-06-15'))
    pressEnter()
    await waitFor(() => expect(probeCalls()).toHaveLength(2))
    await act(async () => {})
    expect(opts.handleAddBlock).toHaveBeenCalledTimes(2)
    act(() => result.current.forgetAutoCreatedPage(todayStr))
    pressEnter()
    await waitFor(() => expect(opts.handleAddBlock).toHaveBeenCalledTimes(3))
  })

  it('leaves the caret of a day it makes to the day, and that of a day it finds to Today', async () => {
    useJournalStore.setState({ caretInBlankToday: true })
    journalPageProbe = makePage({ id: 'P_TODAY', content: todayStr })
    const opts = makeOptions()
    const { rerender } = renderHook((o) => useJournalAutoCreate(o), { initialProps: opts })
    await waitFor(() => expect(probeCalls()).toHaveLength(1))
    await act(async () => {})
    expect(useJournalStore.getState().caretInBlankToday).toBe(true)
    rerender({ ...opts, currentDate: new Date(), pageMapFetchedThisMount: true })
    await waitFor(() => expect(opts.handleAddBlock).toHaveBeenCalledTimes(1))
    expect(useJournalStore.getState().caretInBlankToday).toBe(false)
  })

  it('a click adds to a day with a page, and makes a day again that was deleted elsewhere', async () => {
    const opts = makeOptions({ currentDate: pastDate })
    const { result, rerender } = renderHook((o) => useJournalAutoCreate(o), { initialProps: opts })
    const click = () =>
      act(async () => {
        await result.current.addBlock(pastDateStr)
      })
    await click()
    rerender({ ...opts, pageMap: new Map([[pastDateStr, 'P_PAST']]) })
    await click()
    rerender(opts)
    await click()
    expect(opts.handleAddBlock).toHaveBeenCalledTimes(3)
    expect(probeCalls()).toHaveLength(0)
  })

  it('n creates the day after its create failed', async () => {
    const opts = makeOptions({
      pageMapFetchedThisMount: true,
      handleAddBlock: vi.fn(async (_dateStr: string) => false),
    })
    renderHook(() => useJournalAutoCreate(opts))
    await waitFor(() => expect(opts.handleAddBlock).toHaveBeenCalledTimes(1))
    await act(async () => {})

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }))
    })

    await waitFor(() => expect(opts.handleAddBlock).toHaveBeenCalledTimes(2))
  })

  it("a create that fails after a space switch leaves the other space's claim", async () => {
    let fail: (created: boolean) => void = () => {}
    const handleAddBlock = vi
      .fn(async (_dateStr: string) => true)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            fail = resolve
          }),
      )
    const opts = makeOptions({ pageMapFetchedThisMount: true, handleAddBlock })
    const { rerender } = renderHook((props) => useJournalAutoCreate(props), { initialProps: opts })
    await waitFor(() => expect(handleAddBlock).toHaveBeenCalledTimes(1))
    rerender({ ...opts, spaceId: 'SPACE_OTHER' })
    await waitFor(() => expect(handleAddBlock).toHaveBeenCalledTimes(2))
    await act(async () => fail(false))

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await waitFor(() => expect(probeCalls()).toHaveLength(1))
    await act(async () => {})

    expect(handleAddBlock).toHaveBeenCalledTimes(2)
  })

  it('does not auto-create when the page was created while the probe was out', async () => {
    let answerProbe: (page: BlockRow | null) => void = () => {}
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        get_journal_page_by_date: () =>
          new Promise<BlockRow | null>((resolve) => {
            answerProbe = resolve
          }),
      }),
    )
    const opts = makeOptions()
    const { rerender } = renderHook((props) => useJournalAutoCreate(props), {
      initialProps: opts,
    })
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('get_journal_page_by_date', expect.anything())
    })

    // "Add your first block" created today's page before the probe answered.
    rerender({ ...opts, createdPages: new Map([[todayStr, 'created-page-id']]) })
    await act(async () => {
      answerProbe(null)
    })

    expect(opts.handleAddBlock).not.toHaveBeenCalled()
  })

  // The shortcut tests below run on a *past* date so the mount-effect
  // stays inert (it only fires for today) and the keydown path is
  // exercised in isolation. Since #755 the keydown path shares the
  // mount path's `autoCreatedRef` guard, so a today-keypress after the
  // mount auto-create is correctly a no-op — the old today-based
  // variants of these tests only passed because the mock kept
  // reporting "no page" for a date the hook had already created.
  const pastDate = new Date(2025, 5, 15)
  const pastDateStr = '2025-06-15'

  it('registers Enter keyboard shortcut in daily mode when no page exists', async () => {
    const opts = makeOptions({ currentDate: pastDate })
    renderHook(() => useJournalAutoCreate(opts))

    // Mount-effect skipped (not today).
    expect(opts.handleAddBlock).not.toHaveBeenCalled()

    act(() => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      document.dispatchEvent(event)
    })

    await waitFor(() => {
      expect(opts.handleAddBlock).toHaveBeenCalledWith(pastDateStr, undefined)
    })
  })

  describe('what is typed on an empty day', () => {
    let editor: Editor
    beforeEach(() => {
      const element = document.createElement('div')
      document.body.append(element)
      editor = new Editor({ element, extensions: [Document, Paragraph, Text] })
    })
    afterEach(() => {
      editor.destroy()
      document.body.replaceChildren()
    })

    /** Presses `keys` where the focus is. */
    const type = (...keys: string[]) =>
      act(() => {
        for (const key of keys) fireEvent.keyDown(document.activeElement ?? document.body, { key })
      })
    /** The day's line takes the caret. */
    const caretComes = () => act(async () => editor.view.focus())

    it('starts the day, and is its first line from the first letter on', async () => {
      const opts = makeOptions({ currentDate: pastDate })
      renderHook(() => useJournalAutoCreate(opts))
      type('n', 'o', 'w')
      await waitFor(() => expect(opts.handleAddBlock).toHaveBeenCalledWith(pastDateStr, undefined))
      type('!')
      await caretComes()
      expect(editor.getText()).toBe('now!')
      expect(opts.handleAddBlock).toHaveBeenCalledTimes(1)
      expect(probeCalls()).toHaveLength(1)
    })

    it('is kept on today, whose page is made on arrival, until the caret is there', async () => {
      const opts = makeOptions({ pageMapFetchedThisMount: true })
      renderHook(() => useJournalAutoCreate(opts))
      type('h', 'i')
      await caretComes()
      expect(editor.getText()).toBe('hi')
      expect(opts.handleAddBlock).toHaveBeenCalledTimes(1)
    })

    it('stays in a field that had the focus as today was made', () => {
      const field = document.createElement('input')
      document.body.append(field)
      field.focus()
      renderHook(() => useJournalAutoCreate(makeOptions({ pageMapFetchedThisMount: true })))
      let taken = true
      act(() => {
        taken = !fireEvent.keyDown(field, { key: 'x' })
      })
      expect(taken).toBe(false)
    })

    it('is all there when the days are read only after its first letters', async () => {
      const opts = makeOptions({ loading: true })
      const { rerender } = renderHook((o) => useJournalAutoCreate(o), { initialProps: opts })
      type('h', 'i')
      rerender({ ...opts, loading: false, pageMapFetchedThisMount: true })
      type('!')
      await caretComes()
      expect(editor.getText()).toBe('hi!')
      expect(opts.handleAddBlock).toHaveBeenCalledTimes(1)
    })

    it('is all there after a click that started the day, and after a second one', async () => {
      const opts = makeOptions({ currentDate: pastDate })
      const { result } = renderHook(() => useJournalAutoCreate(opts))
      const click = () => act(() => void result.current.addBlock(pastDateStr))
      click()
      type('h', 'i')
      click()
      type('!')
      await caretComes()
      expect(editor.getText()).toBe('hi!')
      expect(opts.handleAddBlock).toHaveBeenCalledTimes(1)
    })

    it('goes nowhere on a day that turns out to have a page', async () => {
      const opts = makeOptions({ loading: true })
      renderHook(() => useJournalAutoCreate(opts))
      journalPageProbe = makePage({ id: 'P_TODAY', content: todayStr })
      type('W')
      await act(async () => {})
      await caretComes()
      expect(editor.getText()).toBe('')
      expect(probeCalls()).toHaveLength(1)
      expect(opts.handleAddBlock).not.toHaveBeenCalled()
      expect(mockedInvoke).not.toHaveBeenCalledWith('create_block', expect.anything())
    })

    it('goes on on the page a sync has just made, which the journal has not read', async () => {
      const opts = makeOptions({ currentDate: pastDate })
      renderHook(() => useJournalAutoCreate(opts))
      journalPageProbe = makePage({ id: 'P_PAST', content: pastDateStr })
      type('h', 'i')
      await waitFor(() => expect(opts.handleAddBlock).toHaveBeenCalledWith(pastDateStr, 'P_PAST'))
      type('!')
      await caretComes()
      expect(editor.getText()).toBe('hi!')
    })

    it.each([
      ['on arrival', new Date(), ['W']],
      ['after Enter', pastDate, ['Enter', 'W']],
    ] as const)('goes nowhere %s at a day the journal shows', async (_, currentDate, keys) => {
      const day = format(currentDate, 'yyyy-MM-dd')
      journalPageProbe = makePage({ id: 'P_DAY', content: day })
      const opts = makeOptions({ currentDate, pageMap: new Map([[day, 'P_DAY']]) })
      renderHook(() => useJournalAutoCreate(opts))
      type(...keys)
      await act(async () => {})
      expect(probeCalls()).toHaveLength(1)
      expect(opts.handleAddBlock).not.toHaveBeenCalled()
    })

    it('starts nothing while the days cannot be read, and leaves the key', () => {
      renderHook(() => useJournalAutoCreate(makeOptions({ loading: true, failed: true })))
      type('x')
      expect(probeCalls()).toHaveLength(0)
      expect(fireEvent.keyDown(document.body, { key: 'x' })).toBe(true)
    })

    it('is written to its day when another day is opened before the caret comes', async () => {
      const written: unknown[] = []
      mockedInvoke.mockImplementation(
        mockInvokeCommands({
          get_journal_page_by_date: () => journalPageProbe,
          load_page_subtree: () => ({ blocks: [], properties: {}, truncated: false, total: 0 }),
          create_block: ({ parentId, content }) => {
            written.push([parentId, content])
            return undefined
          },
        }),
      )
      const opts = makeOptions({
        currentDate: pastDate,
        handleAddBlock: vi.fn(async () => {
          journalPageProbe = makePage({ id: 'P_PAST', content: pastDateStr })
          return true
        }),
      })
      const { rerender } = renderHook((o) => useJournalAutoCreate(o), { initialProps: opts })
      type('n', 'o', 'Enter', 'w')
      rerender({ ...opts, currentDate: new Date(2025, 5, 16) })
      await waitFor(() =>
        expect(written).toEqual([
          ['P_PAST', 'no'],
          ['P_PAST', 'w'],
        ]),
      )
      await caretComes()
      expect(editor.getText()).toBe('')
    })

    it('is written into the blank line its day was made with', async () => {
      const written: unknown[] = []
      const blank = makeBlockRow({ id: 'B_BLANK', content: '', parent_id: 'P_PAST' })
      mockedInvoke.mockImplementation(
        mockInvokeCommands({
          get_journal_page_by_date: () => journalPageProbe,
          load_page_subtree: () => ({
            blocks: [blank],
            properties: {},
            truncated: false,
            total: 1,
          }),
          edit_block: ({ blockId, toText, baseText }) =>
            void written.push([blockId, toText, baseText]),
          create_block: ({ parentId, content }) => void written.push([parentId, content]),
        }),
      )
      const opts = makeOptions({
        currentDate: pastDate,
        handleAddBlock: vi.fn(async () => {
          journalPageProbe = makePage({ id: 'P_PAST', content: pastDateStr })
          useBlockStore.getState().setFocused('B_BLANK')
          return true
        }),
      })
      const { rerender } = renderHook((o) => useJournalAutoCreate(o), { initialProps: opts })
      type('n', 'o', 'Enter', 'w')
      rerender({ ...opts, currentDate: new Date(2025, 5, 16) })
      await waitFor(() =>
        expect(written).toEqual([
          ['B_BLANK', 'no', ''],
          ['P_PAST', 'w'],
        ]),
      )
    })

    it('is not taken to another day opened meanwhile', async () => {
      const opts = makeOptions({ currentDate: pastDate })
      const { rerender } = renderHook((o) => useJournalAutoCreate(o), { initialProps: opts })
      type('n')
      await waitFor(() => expect(opts.handleAddBlock).toHaveBeenCalled())
      rerender({ ...opts, currentDate: new Date(2025, 5, 16) })
      await caretComes()
      expect(editor.getText()).toBe('')
    })

    it.each([
      ['Space, which scrolls', { key: ' ' }],
      ['the key that opens the shortcuts', { key: '?', shiftKey: true }],
      ['a chord', { key: 'x', ctrlKey: true }],
      ['an arrow', { key: 'ArrowDown' }],
    ])('does not start with %s', async (_name, init) => {
      const opts = makeOptions({ currentDate: pastDate })
      renderHook(() => useJournalAutoCreate(opts))
      act(() => void fireEvent.keyDown(document.body, init))
      await act(async () => {})
      expect(probeCalls()).toHaveLength(0)
    })

    it('starts nothing on a day the page map has, nor while a menu is open', async () => {
      const written = makeOptions({
        currentDate: pastDate,
        pageMap: new Map([[pastDateStr, 'P_PAST']]),
      })
      const { rerender } = renderHook((o) => useJournalAutoCreate(o), { initialProps: written })
      type('x')
      const menu = document.createElement('div')
      menu.setAttribute('role', 'menu')
      menu.dataset['state'] = 'open'
      document.body.append(menu)
      rerender({ ...written, pageMap: new Map() })
      type('x')
      await act(async () => {})
      expect(probeCalls()).toHaveLength(0)
    })
  })

  it('rapid double-press creates the page only once (#755)', async () => {
    const opts = makeOptions({ currentDate: pastDate })
    renderHook(() => useJournalAutoCreate(opts))

    // Both presses land before either probe resolves, so both probes
    // report "no page". The shared autoCreatedRef guard must collapse
    // the two creations into one.
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })

    await waitFor(() => {
      expect(opts.handleAddBlock).toHaveBeenCalledTimes(1)
    })
    expect(opts.handleAddBlock).toHaveBeenCalledWith(pastDateStr, undefined)

    // The race is at the probe level — both probes fired…
    const probes = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_journal_page_by_date')
    expect(probes).toHaveLength(2)

    // …but after every pending probe settles, still exactly one create.
    await Promise.resolve()
    await Promise.resolve()
    expect(opts.handleAddBlock).toHaveBeenCalledTimes(1)
  })

  it('shortcut works on a past date when mount-effect did not auto-create', async () => {
    // Validates that the keyboard shortcut earns its keep after the
    // Follow-up: it remains the only way to backfill a past
    // day's page now that the mount-effect is restricted to today.
    const opts = makeOptions({ currentDate: pastDate })
    renderHook(() => useJournalAutoCreate(opts))

    // The mount-effect skipped (not today), so handleAddBlock was never
    // called. A letter should now route through the probe and
    // create the page.
    expect(opts.handleAddBlock).not.toHaveBeenCalled()

    act(() => {
      const event = new KeyboardEvent('keydown', { key: 'n', bubbles: true })
      document.dispatchEvent(event)
    })

    await waitFor(() => {
      expect(opts.handleAddBlock).toHaveBeenCalledWith(pastDateStr, undefined)
    })
  })

  it('does not trigger shortcut when mode is not daily', async () => {
    const opts = makeOptions({ mode: 'weekly' })
    renderHook(() => useJournalAutoCreate(opts))

    act(() => {
      const event = new KeyboardEvent('keydown', { key: 'n', bubbles: true })
      document.dispatchEvent(event)
    })

    await Promise.resolve()
    expect(opts.handleAddBlock).not.toHaveBeenCalled()
  })

  it('does not trigger shortcut when probe reports an existing page', async () => {
    // Existing-page probe response — both the mount-effect probe and the
    // shortcut-driven probe see this answer.
    journalPageProbe = makePage({ id: 'EXISTING', content: todayStr })
    const opts = makeOptions()
    renderHook(() => useJournalAutoCreate(opts))

    // Wait for mount probe to settle so we know the existing-page branch
    // is in effect before dispatching the keypress.
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalled()
    })
    await Promise.resolve()

    act(() => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      document.dispatchEvent(event)
    })

    // Allow the shortcut probe's .then() to run.
    await Promise.resolve()
    await Promise.resolve()
    expect(opts.handleAddBlock).not.toHaveBeenCalled()
  })

  it('does not trigger shortcut when target is a contenteditable', async () => {
    // Past date: the mount-effect stays inert, so if the target check
    // failed the keypress *would* probe and create — the absence
    // assertion below is meaningful (not masked by the guard).
    const opts = makeOptions({ currentDate: pastDate })
    renderHook(() => useJournalAutoCreate(opts))

    expect(opts.handleAddBlock).not.toHaveBeenCalled()

    const editable = document.createElement('div')
    editable.contentEditable = 'true'
    Object.defineProperty(editable, 'isContentEditable', {
      value: true,
      configurable: true,
    })
    document.body.append(editable)

    act(() => {
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }))
    })

    await Promise.resolve()
    expect(opts.handleAddBlock).not.toHaveBeenCalled()
    // The target check short-circuits before the IPC probe fires.
    const probes = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_journal_page_by_date')
    expect(probes).toHaveLength(0)
    document.body.removeChild(editable)
  })

  it('does not trigger shortcut when target is an input', async () => {
    const opts = makeOptions({ currentDate: pastDate })
    renderHook(() => useJournalAutoCreate(opts))

    expect(opts.handleAddBlock).not.toHaveBeenCalled()

    const input = document.createElement('input')
    document.body.append(input)

    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }))
    })

    await Promise.resolve()
    expect(opts.handleAddBlock).not.toHaveBeenCalled()
    const probes = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_journal_page_by_date')
    expect(probes).toHaveLength(0)
    document.body.removeChild(input)
  })

  it.each([
    ['a button', '<button></button>'],
    ['a link', '<a href="#x"></a>'],
    ['a role=radio item', '<div role="radio"></div>'],
  ])('leaves Enter on %s to the control (#5301)', async (_label, html) => {
    const opts = makeOptions({ currentDate: pastDate })
    renderHook(() => useJournalAutoCreate(opts))
    const template = document.createElement('template')
    template.innerHTML = html
    const control = template.content.firstElementChild as HTMLElement
    const child = document.createElement('span')
    control.append(child)
    document.body.append(control)

    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    act(() => {
      child.dispatchEvent(event)
    })

    await Promise.resolve()
    expect(event.defaultPrevented).toBe(false)
    expect(opts.handleAddBlock).not.toHaveBeenCalled()
    const probes = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_journal_page_by_date')
    expect(probes).toHaveLength(0)
    control.remove()
  })

  it('still creates on n from a focused button (#5301)', async () => {
    const opts = makeOptions({ currentDate: pastDate })
    renderHook(() => useJournalAutoCreate(opts))
    const button = document.createElement('button')
    document.body.append(button)

    act(() => {
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }))
    })

    await waitFor(() => {
      expect(opts.handleAddBlock).toHaveBeenCalledWith(pastDateStr, undefined)
    })
    button.remove()
  })

  it('cleans up keyboard listener on unmount', async () => {
    const spy = vi.fn()
    // Past date: the mount-effect never creates, so a leaked listener
    // *would* create on the post-unmount keypress — keeps the absence
    // assertion meaningful under the autoCreatedRef guard.
    const opts = makeOptions({ currentDate: pastDate, handleAddBlock: spy })
    const removeEventListenerSpy = vi.spyOn(document, 'removeEventListener')
    const { unmount } = renderHook(() => useJournalAutoCreate(opts))

    expect(spy).not.toHaveBeenCalled()

    unmount()

    expect(removeEventListenerSpy).toHaveBeenCalledWith('keydown', expect.any(Function))

    act(() => {
      const event = new KeyboardEvent('keydown', { key: 'n', bubbles: true })
      document.dispatchEvent(event)
    })

    await Promise.resolve()
    expect(spy).not.toHaveBeenCalled()
    removeEventListenerSpy.mockRestore()
  })

  describe('when the today probe fails', () => {
    it('logs a warning and does not create the page', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      mockedInvoke.mockImplementation(
        mockInvokeCommands({
          get_journal_page_by_date: () => {
            throw new Error('probe down')
          },
        }),
      )
      const opts = makeOptions()
      renderHook(() => useJournalAutoCreate(opts))
      await waitFor(() => {
        expect(warn).toHaveBeenCalledWith(
          'useJournalAutoCreate',
          'journal page probe failed',
          { dateStr: todayStr },
          expect.anything(),
        )
      })
      expect(opts.handleAddBlock).not.toHaveBeenCalled()
      warn.mockRestore()
    })
  })
})
