/**
 * Tests for journal store — setMode, setCurrentDate, navigateToDate,
 * goToDateAndScroll, clearScrollTarget.
 *
 * Covers all five store actions and validates correct state isolation
 * (each action only touches its intended fields).
 *
 * Also covers the per-space slices and the
 * `useSpaceStore` flush/pull subscriber. Per-space tests live in
 * `useJournalStore.test.ts` (separate file because they exercise the
 * subscriber side-effect, which needs careful isolation).
 */

import { format } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MIN_JOURNAL_DATE } from '@/lib/date-utils'
import { type JournalMode, parseISODate, useJournalStore } from '@/stores/journal'

beforeEach(() => {
  useJournalStore.setState({
    mode: 'daily',
    currentDate: new Date(2026, 0, 1),
    currentDateBySpace: {},
    modeBySpace: {},
    scrollToDate: null,
    scrollToPanel: null,
    caretInBlankToday: false,
  })
})

describe('journal store', () => {
  it('scrollToDate defaults to null', () => {
    expect(useJournalStore.getState().scrollToDate).toBeNull()
  })

  // -- openMode --
  describe('openMode', () => {
    const FRIDAY = new Date(2026, 2, 13)
    const opens = (currentDate: Date, from: 'daily' | 'weekly' = 'daily') => {
      useJournalStore.setState({ mode: from, currentDate })
      useJournalStore.getState().openMode('weekly')
      expect(useJournalStore.getState().mode).toBe('weekly')
      return useJournalStore.getState().scrollToDate
    }
    beforeEach(() => vi.useFakeTimers({ now: new Date(2026, 2, 13, 12) }))
    afterEach(() => {
      vi.useRealTimers()
    })

    it('opens Week on today when it holds it, and any other week at its top', () => {
      expect(opens(new Date(2026, 2, 9))).toBe('2026-03-13')
      expect(opens(new Date(2026, 2, 8))).toBeNull()
      expect(opens(new Date(2026, 2, 16))).toBeNull()
    })

    it('opens Week at its top on its first day', () => {
      vi.setSystemTime(new Date(2026, 2, 9, 12))
      expect(opens(FRIDAY)).toBeNull()
    })

    it('leaves a Week that comes back from another view where it was', () => {
      expect(opens(FRIDAY, 'weekly')).toBeNull()
    })

    it('opens on today for a date given in Week', () => {
      useJournalStore.setState({ mode: 'weekly', currentDate: new Date(2026, 2, 20) })
      useJournalStore.getState().openMode('weekly', new Date(2026, 2, 9))
      expect(useJournalStore.getState()).toMatchObject({
        currentDate: new Date(2026, 2, 9),
        scrollToDate: '2026-03-13',
      })
    })

    it('scrolls nothing in the other modes', () => {
      useJournalStore.setState({ currentDate: FRIDAY })
      useJournalStore.getState().openMode('monthly')
      expect(useJournalStore.getState()).toMatchObject({ mode: 'monthly', scrollToDate: null })
    })

    it('opens on today when the app starts in Week', async () => {
      localStorage.setItem(
        'agaric:journal',
        JSON.stringify({
          state: {
            currentDateBySpace: { __legacy__: '2026-03-11' },
            modeBySpace: { __legacy__: 'weekly' },
            knownToday: '2026-03-12',
          },
          version: 1,
        }),
      )
      vi.resetModules()
      const { useJournalStore: started } = await import('@/stores/journal')
      expect(started.getState()).toMatchObject({ mode: 'weekly', scrollToDate: '2026-03-13' })
      localStorage.removeItem('agaric:journal')
    })
  })

  // -- setMode --
  it('setMode updates the mode', () => {
    useJournalStore.getState().setMode('weekly')
    expect(useJournalStore.getState().mode).toBe('weekly')
  })

  it('setMode does not change currentDate or scrollToDate', () => {
    const dateBefore = useJournalStore.getState().currentDate
    useJournalStore.getState().setMode('monthly')
    expect(useJournalStore.getState().currentDate).toEqual(dateBefore)
    expect(useJournalStore.getState().scrollToDate).toBeNull()
  })

  // -- setCurrentDate --
  it('setCurrentDate updates the currentDate', () => {
    const newDate = new Date(2026, 5, 15)
    useJournalStore.getState().setCurrentDate(newDate)
    expect(useJournalStore.getState().currentDate).toEqual(newDate)
  })

  it('setCurrentDate does not change mode or scrollToDate', () => {
    useJournalStore.setState({ mode: 'weekly' })
    useJournalStore.getState().setCurrentDate(new Date(2026, 6, 1))
    expect(useJournalStore.getState().mode).toBe('weekly')
    expect(useJournalStore.getState().scrollToDate).toBeNull()
  })

  // -- navigateToDate --
  it('navigateToDate sets both currentDate and mode', () => {
    const newDate = new Date(2026, 11, 25)
    useJournalStore.getState().navigateToDate(newDate, 'monthly')
    const state = useJournalStore.getState()
    expect(state.currentDate).toEqual(newDate)
    expect(state.mode).toBe('monthly')
  })

  it('navigateToDate does not change scrollToDate', () => {
    useJournalStore.setState({ scrollToDate: '2026-01-01' })
    useJournalStore.getState().navigateToDate(new Date(), 'agenda')
    expect(useJournalStore.getState().scrollToDate).toBe('2026-01-01')
  })

  it('goToDateAndScroll sets currentDate and scrollToDate', () => {
    const target = new Date(2026, 2, 15)
    useJournalStore.getState().goToDateAndScroll(target, '2026-03-15')

    const state = useJournalStore.getState()
    expect(state.currentDate).toEqual(target)
    expect(state.scrollToDate).toBe('2026-03-15')
  })

  it('clearScrollTarget sets scrollToDate to null', () => {
    useJournalStore.setState({ scrollToDate: '2026-03-15' })
    expect(useJournalStore.getState().scrollToDate).toBe('2026-03-15')

    useJournalStore.getState().clearScrollTarget()
    expect(useJournalStore.getState().scrollToDate).toBeNull()
  })

  it('goToDateAndScroll followed by clearScrollTarget resets scrollToDate', () => {
    const target = new Date(2026, 5, 10)
    const { goToDateAndScroll, clearScrollTarget } = useJournalStore.getState()

    goToDateAndScroll(target, '2026-06-10')
    expect(useJournalStore.getState().scrollToDate).toBe('2026-06-10')

    clearScrollTarget()
    expect(useJournalStore.getState().scrollToDate).toBeNull()
    // currentDate should remain unchanged
    expect(useJournalStore.getState().currentDate).toEqual(target)
  })

  it('goToDateAndScroll does not change mode', () => {
    useJournalStore.setState({ mode: 'weekly' })
    const target = new Date(2026, 2, 31)

    useJournalStore.getState().goToDateAndScroll(target, '2026-03-31')

    expect(useJournalStore.getState().mode).toBe('weekly')
  })

  it('goToDateAndPanel sets currentDate, mode=daily, and scrollToPanel', () => {
    const target = new Date(2026, 5, 10)
    useJournalStore.getState().goToDateAndPanel(target, 'due')

    const state = useJournalStore.getState()
    expect(state.currentDate).toEqual(target)
    expect(state.mode).toBe('daily')
    expect(state.scrollToPanel).toBe('due')
  })

  describe('step', () => {
    const stepped = (mode: JournalMode, from: Date, delta: -1 | 1) => {
      useJournalStore.setState({ mode, currentDate: from })
      useJournalStore.getState().step(delta)
      return format(useJournalStore.getState().currentDate, 'yyyy-MM-dd')
    }

    it('goes one day, week or month', () => {
      const from = new Date(2025, 0, 15)
      expect(stepped('daily', from, -1)).toBe('2025-01-14')
      expect(stepped('daily', from, 1)).toBe('2025-01-16')
      expect(stepped('weekly', from, -1)).toBe('2025-01-08')
      expect(stepped('weekly', from, 1)).toBe('2025-01-22')
      expect(stepped('monthly', from, -1)).toBe('2024-12-15')
      expect(stepped('monthly', from, 1)).toBe('2025-02-15')
    })

    it.each(['stream', 'agenda'] as const)('leaves the date in the %s', (mode) => {
      const from = new Date(2025, 0, 15)
      expect(stepped(mode, from, -1)).toBe('2025-01-15')
      expect(stepped(mode, from, 1)).toBe('2025-01-15')
    })

    it('stops on the first and the last day of the journal, at any hour', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime(new Date(2026, 5, 10, 12))
        expect(stepped('monthly', new Date(2027, 5, 10, 9), 1)).toBe('2027-06-10')
        expect(stepped('daily', new Date(2027, 5, 9, 15), 1)).toBe('2027-06-10')
        const noon = new Date(MIN_JOURNAL_DATE)
        noon.setHours(12)
        expect(stepped('daily', noon, -1)).toBe(format(MIN_JOURNAL_DATE, 'yyyy-MM-dd'))
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('goToToday', () => {
    const today = new Date(2026, 5, 10, 12)

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(today)
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it.each(['agenda', 'stream'] as const)('%s switches to daily on today', (mode) => {
      useJournalStore.setState({ mode })
      useJournalStore.getState().goToToday()

      const state = useJournalStore.getState()
      expect(state.mode).toBe('daily')
      expect(state.currentDate).toEqual(today)
      expect(state.scrollToDate).toBeNull()
      expect(state.caretInBlankToday).toBe(true)
    })

    it.each([
      ['weekly', new Date(2026, 5, 8)],
      ['monthly', new Date(2026, 5, 30)],
    ] as const)('%s with today in it goes on to the day', (mode, currentDate) => {
      useJournalStore.setState({ mode, currentDate })
      useJournalStore.getState().goToToday()

      const state = useJournalStore.getState()
      expect(state.mode).toBe('daily')
      expect(state.currentDate).toEqual(today)
      expect(state.caretInBlankToday).toBe(true)
    })

    // The pane is from 50 to 650 px.
    it.each([
      [20, 'weekly'],
      [600, 'weekly'],
      [50, 'daily'],
      [500, 'daily'],
    ])("in today's week, its name %i px down the screen, Today leaves %s", (top, mode) => {
      const rect = (el: Element, box: Partial<DOMRect>) => {
        el.getBoundingClientRect = () => box as DOMRect
      }
      document.body.innerHTML =
        '<main data-slot="main-content"><section id="journal-2026-06-10"><h2></h2></section></main>'
      rect(document.querySelector('main') as Element, { top: 50, bottom: 650 })
      rect(document.querySelector('h2') as Element, { top })
      useJournalStore.setState({ mode: 'weekly', currentDate: today })
      useJournalStore.getState().goToToday()
      document.body.replaceChildren()

      const state = useJournalStore.getState()
      expect(state.mode).toBe(mode)
      expect(state.scrollToDate).toBe(mode === 'weekly' ? '2026-06-10' : null)
    })

    it.each([
      ['weekly', new Date(2026, 5, 7)],
      ['monthly', new Date(2026, 4, 31)],
    ] as const)('%s elsewhere keeps the mode and scrolls to today', (mode, currentDate) => {
      useJournalStore.setState({ mode, currentDate })
      useJournalStore.getState().goToToday()

      const state = useJournalStore.getState()
      expect(state.mode).toBe(mode)
      expect(state.currentDate).toEqual(today)
      expect(state.scrollToDate).toBe('2026-06-10')
      expect(state.caretInBlankToday).toBe(false)
    })

    it('daily only sets the date', () => {
      useJournalStore.getState().goToToday()

      const state = useJournalStore.getState()
      expect(state.mode).toBe('daily')
      expect(state.currentDate).toEqual(today)
      expect(state.scrollToDate).toBeNull()
      expect(state.caretInBlankToday).toBe(true)
    })
  })

  it('clearScrollTarget clears both scrollToDate and scrollToPanel', () => {
    useJournalStore.setState({ scrollToDate: '2026-06-10', scrollToPanel: 'references' })
    useJournalStore.getState().clearScrollTarget()

    const state = useJournalStore.getState()
    expect(state.scrollToDate).toBeNull()
    expect(state.scrollToPanel).toBeNull()
  })

  // -- parseISODate (reject wrap-around invalid dates) --
  it('parseISODate rejects out-of-range components (2026-13-45)', () => {
    expect(parseISODate('2026-13-45')).toBeNull()
  })

  it('parseISODate rejects day-overflow wrap (2026-02-30 → Mar 2)', () => {
    expect(parseISODate('2026-02-30')).toBeNull()
  })
})

// CR-PERSIST — coercing `migrate` seam. The migrate is the safety net for a
// future `version` bump (without it zustand silently discards the persisted
// blob to defaults, losing every space's last-active date/mode) and doubles
// as corruption defense for a malformed `localStorage` payload. Reached
// through the same public seam zustand uses on rehydrate.
describe('journal persist migrate', () => {
  const migrate = useJournalStore.persist.getOptions().migrate

  interface PersistedJournal {
    currentDateBySpace: Record<string, string>
    modeBySpace: Record<string, string>
    modeBeforeAgendaBySpace: Record<string, string>
    knownToday: string
  }
  const run = (blob: unknown): PersistedJournal => migrate?.(blob, 0) as PersistedJournal

  it('is wired into the persist options', () => {
    expect(typeof migrate).toBe('function')
  })

  it('returns empty slices for a null/undefined or non-object blob', () => {
    expect(run(undefined)).toEqual({
      currentDateBySpace: {},
      modeBySpace: {},
      modeBeforeAgendaBySpace: {},
      knownToday: '',
    })
    expect(run('corrupt')).toEqual({
      currentDateBySpace: {},
      modeBySpace: {},
      modeBeforeAgendaBySpace: {},
      knownToday: '',
    })
  })

  it('preserves valid per-space dates and modes', () => {
    const blob = {
      currentDateBySpace: { SPACE_A: '2026-05-25', SPACE_B: '2026-01-01' },
      modeBySpace: { SPACE_A: 'weekly', SPACE_B: 'agenda' },
      modeBeforeAgendaBySpace: { SPACE_B: 'monthly' },
      knownToday: '2026-05-25',
    }
    expect(run(blob)).toEqual(blob)
  })

  it('drops entries with invalid calendar dates', () => {
    const result = run({
      currentDateBySpace: { OK: '2026-05-25', BAD: '2026-13-45', WRAP: '2026-02-30', X: 5 },
    })
    expect(result.currentDateBySpace).toEqual({ OK: '2026-05-25' })
  })

  it('drops entries with unknown journal modes', () => {
    const result = run({ modeBySpace: { OK: 'daily', BAD: 'yearly', X: 1 } })
    expect(result.modeBySpace).toEqual({ OK: 'daily' })
  })

  it('is idempotent — coercing an already-valid blob is a no-op', () => {
    const blob = {
      currentDateBySpace: { SPACE_A: '2026-05-25', SPACE_B: '2026-01-01' },
      modeBySpace: { SPACE_A: 'weekly', SPACE_B: 'agenda' },
      modeBeforeAgendaBySpace: { SPACE_B: 'monthly' },
      knownToday: '2026-05-25',
    }
    const once = run(blob)
    const twice = run(once)
    expect(twice).toEqual(once)
    expect(once).toEqual(blob)
  })
})

// ---------------------------------------------------------------------------
// CR-PERSIST — coercing `merge`. zustand's persist middleware only
// invokes `migrate` when the stored version DIFFERS from `options.version`.
// A corrupt blob that still carries the CURRENT `version: 1` (or a
// non-numeric version) bypasses `migrate` entirely and is handed RAW to the
// default shallow `merge`, letting a malformed `localStorage` payload reach
// the date / mode selectors. The coercion therefore also lives in a custom
// `merge` — this block pins that seam (mirrors navigation.test.ts).
// ---------------------------------------------------------------------------
describe('journal persist merge (#823 — same-version blobs bypass migrate)', () => {
  const options = useJournalStore.persist.getOptions()
  const defaults = {
    currentDateBySpace: {},
    modeBySpace: {},
  } as unknown as Parameters<NonNullable<typeof options.merge>>[1]

  interface MergedJournal {
    currentDateBySpace: Record<string, string>
    modeBySpace: Record<string, string>
  }
  function mergeRun(blob: unknown): MergedJournal {
    return options.merge?.(blob, defaults) as unknown as MergedJournal
  }

  it('is wired into the persist options', () => {
    expect(typeof options.merge).toBe('function')
  })

  // The headline #823 case: a same-version (v1) blob carrying garbage
  // fields. Previously this flowed raw through the default shallow merge.
  it('coerces a corrupt same-version blob instead of passing it through', () => {
    const result = mergeRun({
      currentDateBySpace: { OK: '2026-05-25', BAD: '2026-13-45', WRAP: '2026-02-30', X: 5 },
      modeBySpace: { OK: 'daily', BAD: 'yearly', Y: 1 },
    })
    expect(result.currentDateBySpace).toEqual({ OK: '2026-05-25' })
    expect(result.modeBySpace).toEqual({ OK: 'daily' })
  })

  it('passes a well-formed blob through unchanged', () => {
    const blob = {
      currentDateBySpace: { SPACE_A: '2026-05-25' },
      modeBySpace: { SPACE_A: 'weekly' },
    }
    const result = mergeRun(blob)
    expect(result.currentDateBySpace).toEqual({ SPACE_A: '2026-05-25' })
    expect(result.modeBySpace).toEqual({ SPACE_A: 'weekly' })
  })

  it('falls back to empty slices when storage is empty (undefined persisted)', () => {
    const result = mergeRun(undefined)
    expect(result.currentDateBySpace).toEqual({})
    expect(result.modeBySpace).toEqual({})
  })

  it('does not throw on a wholly non-object blob', () => {
    expect(() => mergeRun('corrupt')).not.toThrow()
    expect(mergeRun('corrupt')).toMatchObject({ currentDateBySpace: {}, modeBySpace: {} })
  })

  // The corrupt-blob path actually demonstrated end-to-end: seed
  // localStorage with a same-version blob and rehydrate the live store.
  it('end-to-end: rehydrating a same-version corrupt blob repairs the store', () => {
    const STORAGE_KEY = 'agaric:journal'
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        state: {
          currentDateBySpace: { OK: '2026-05-25', BAD: '2026-13-45' },
          modeBySpace: { OK: 'weekly', BAD: 'yearly' },
        },
        version: 1,
      }),
    )

    expect(() => useJournalStore.persist.rehydrate()).not.toThrow()

    const state = useJournalStore.getState()
    expect(state.currentDateBySpace).toEqual({ OK: '2026-05-25' })
    expect(state.modeBySpace).toEqual({ OK: 'weekly' })

    localStorage.removeItem(STORAGE_KEY)
  })
})
