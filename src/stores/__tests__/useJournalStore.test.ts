/**
 * Per-space journal store tests.
 *
 * Verifies the `currentDateBySpace` / `modeBySpace` slices, the
 * `useSpaceStore` flush/pull subscriber, the rehydrate-after-deletion
 * fallback, and the persistence partialize round-trip. Mirrors the
 * `useNavigationStore` per-space tab tests.
 *
 * The subscriber is module-scoped (registered when `journal.ts` first
 * imports), so each test must drive `useSpaceStore.setState` to fire it.
 * `prevSpaceKey` inside the subscriber is module-private and persists
 * across tests within the same vitest worker — tests that need to
 * observe the "first fire" behaviour deliberately don't reset it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { reconcileJournalOnSpaceChange, useJournalStore } from '@/stores/journal'
import { useSpaceStore } from '@/stores/space'

const PERSONAL = 'SPACE_PERSONAL'
const WORK = 'SPACE_WORK'

beforeEach(() => {
  // Reset both stores to clean defaults so tests don't observe leakage.
  useJournalStore.setState({
    mode: 'daily',
    currentDate: new Date(2026, 0, 1),
    currentDateBySpace: {},
    modeBySpace: {},
    scrollToDate: null,
    scrollToPanel: null,
  })
  useSpaceStore.setState({
    currentSpaceId: null,
    availableSpaces: [],
    isReady: false,
  })
  localStorage.clear()
})

describe('useJournalStore — per-space slices', () => {
  // ------------------------------------------------------------------
  // Slice update on action
  // ------------------------------------------------------------------

  it('setCurrentDate writes the active-space slice', () => {
    useSpaceStore.setState({ currentSpaceId: PERSONAL })
    const date = new Date(2026, 5, 15)
    useJournalStore.getState().setCurrentDate(date)

    const state = useJournalStore.getState()
    expect(state.currentDate).toEqual(date)
    expect(state.currentDateBySpace[PERSONAL]).toBe('2026-06-15')
  })

  it('setMode writes the active-space slice', () => {
    useSpaceStore.setState({ currentSpaceId: PERSONAL })
    useJournalStore.getState().setMode('weekly')

    const state = useJournalStore.getState()
    expect(state.mode).toBe('weekly')
    expect(state.modeBySpace[PERSONAL]).toBe('weekly')
  })

  it('navigateToDate writes both slices', () => {
    useSpaceStore.setState({ currentSpaceId: PERSONAL })
    useJournalStore.getState().navigateToDate(new Date(2026, 11, 25), 'monthly')

    const state = useJournalStore.getState()
    expect(state.currentDateBySpace[PERSONAL]).toBe('2026-12-25')
    expect(state.modeBySpace[PERSONAL]).toBe('monthly')
  })

  // ------------------------------------------------------------------
  // Space-switch subscriber: flush + pull
  // ------------------------------------------------------------------

  it('switching space flushes outgoing slice and pulls incoming slice', () => {
    // Start in Personal at 2026-04-15 + weekly.
    useSpaceStore.setState({ currentSpaceId: PERSONAL })
    useJournalStore.getState().navigateToDate(new Date(2026, 3, 15), 'weekly')

    // Pre-seed Work's slice (as if the user previously had it).
    useJournalStore.setState((s) => ({
      currentDateBySpace: { ...s.currentDateBySpace, [WORK]: '2025-12-01' },
      modeBySpace: { ...s.modeBySpace, [WORK]: 'monthly' },
    }))

    // Switch to Work.
    useSpaceStore.setState({ currentSpaceId: WORK })

    const state = useJournalStore.getState()
    // Outgoing flush: Personal slice still has the date we set.
    expect(state.currentDateBySpace[PERSONAL]).toBe('2026-04-15')
    expect(state.modeBySpace[PERSONAL]).toBe('weekly')
    // Incoming pull: flat fields reflect Work.
    expect(state.currentDateBySpace[WORK]).toBe('2025-12-01')
    expect(state.modeBySpace[WORK]).toBe('monthly')
    expect(state.currentDate.getFullYear()).toBe(2025)
    expect(state.currentDate.getMonth()).toBe(11)
    expect(state.currentDate.getDate()).toBe(1)
    expect(state.mode).toBe('monthly')
  })

  it('switching to a fresh space defaults to today + daily', () => {
    // Start in Personal with a non-default date.
    useSpaceStore.setState({ currentSpaceId: PERSONAL })
    useJournalStore.getState().navigateToDate(new Date(2026, 3, 15), 'weekly')

    // Switch to a Work that has never been visited — no slice yet.
    useSpaceStore.setState({ currentSpaceId: WORK })

    const state = useJournalStore.getState()
    expect(state.mode).toBe('daily')
    // Date defaults to today; we can't pin the exact day in a unit test
    // (CI clock varies), but the YYYY-MM-DD ISO of currentDate must
    // match what got seeded in the slice for Work.
    const todayISO = `${state.currentDate.getFullYear()}-${String(state.currentDate.getMonth() + 1).padStart(2, '0')}-${String(state.currentDate.getDate()).padStart(2, '0')}`
    expect(state.currentDateBySpace[WORK]).toBe(todayISO)
    expect(state.modeBySpace[WORK]).toBe('daily')
  })

  it('switching back restores the original space slice', () => {
    useSpaceStore.setState({ currentSpaceId: PERSONAL })
    useJournalStore.getState().navigateToDate(new Date(2026, 3, 15), 'weekly')

    useSpaceStore.setState({ currentSpaceId: WORK })
    useJournalStore.getState().navigateToDate(new Date(2025, 11, 1), 'monthly')

    // Swap back to Personal — flat fields must restore the original
    // 2026-04-15 weekly view.
    useSpaceStore.setState({ currentSpaceId: PERSONAL })

    const state = useJournalStore.getState()
    expect(state.mode).toBe('weekly')
    expect(state.currentDate.getFullYear()).toBe(2026)
    expect(state.currentDate.getMonth()).toBe(3) // April (0-indexed)
    expect(state.currentDate.getDate()).toBe(15)
  })

  it('rehydrate after a space deletion: stale slice id falls through to today + daily', () => {
    // Simulate a rehydrate-with-deleted-space scenario: persisted
    // slices contain a space id that no longer exists. Switching to
    // a different (or fresh) space must not crash and must default
    // to today + daily.
    useJournalStore.setState({
      currentDateBySpace: { DELETED_SPACE: '2024-01-01' },
      modeBySpace: { DELETED_SPACE: 'monthly' },
    })

    useSpaceStore.setState({ currentSpaceId: WORK })

    const state = useJournalStore.getState()
    // Work has no slice → falls back to today.
    expect(state.mode).toBe('daily')
    const todayISO = `${state.currentDate.getFullYear()}-${String(state.currentDate.getMonth() + 1).padStart(2, '0')}-${String(state.currentDate.getDate()).padStart(2, '0')}`
    expect(state.currentDateBySpace[WORK]).toBe(todayISO)
  })

  // ------------------------------------------------------------------
  // Persistence round-trip
  // ------------------------------------------------------------------

  it('persists per-space slices to localStorage (round-trip survives reload)', () => {
    useSpaceStore.setState({ currentSpaceId: PERSONAL })
    useJournalStore.getState().navigateToDate(new Date(2026, 5, 15), 'weekly')

    // Inspect the localStorage payload — zustand persist writes a JSON
    // blob keyed by the store's `name`. The `partialize` in the store
    // emits only the per-space slices.
    const raw = localStorage.getItem('agaric:journal')
    expect(raw).not.toBeNull()
    const parsed = JSON.parse(raw as string)
    expect(parsed.state.currentDateBySpace[PERSONAL]).toBe('2026-06-15')
    expect(parsed.state.modeBySpace[PERSONAL]).toBe('weekly')
    // The flat `currentDate` / `mode` fields are NOT persisted (they
    // are derived from the active slice on rehydrate).
    expect(parsed.state.currentDate).toBeUndefined()
    expect(parsed.state.mode).toBeUndefined()
  })

  // ------------------------------------------------------------------
  // First fire (`prevKey === newKey`) — the rehydrate reconcile.
  //
  // This path used to be unreachable from the test runtime (the
  // module-level subscriber fires it once, at import). Adopting
  // `createPerSpaceSlice` re-exports the wired reconcile, so the boot
  // behaviour every returning user hits is now actually covered.
  // ------------------------------------------------------------------

  it('first fire pulls the active space slice into the flat mirror', () => {
    useJournalStore.setState({
      currentDateBySpace: { [PERSONAL]: '2026-03-09' },
      modeBySpace: { [PERSONAL]: 'monthly' },
    })

    reconcileJournalOnSpaceChange(PERSONAL, PERSONAL)

    const state = useJournalStore.getState()
    expect(state.mode).toBe('monthly')
    expect(state.currentDate.getFullYear()).toBe(2026)
    expect(state.currentDate.getMonth()).toBe(2)
    expect(state.currentDate.getDate()).toBe(9)
  })

  it('first fire seeds an absent slice from the flat defaults', () => {
    reconcileJournalOnSpaceChange(PERSONAL, PERSONAL)

    const state = useJournalStore.getState()
    // The mirror is untouched (the store defaults set in beforeEach)…
    expect(state.mode).toBe('daily')
    expect(state.currentDate).toEqual(new Date(2026, 0, 1))
    // …and the slice now holds it, so the next switch flushes cleanly.
    expect(state.currentDateBySpace[PERSONAL]).toBe('2026-01-01')
    expect(state.modeBySpace[PERSONAL]).toBe('daily')
  })

  it('first fire keeps a half-present slice and defaults the missing half', () => {
    useJournalStore.setState({
      currentDateBySpace: { [PERSONAL]: '2026-03-09' },
      modeBySpace: {},
    })

    reconcileJournalOnSpaceChange(PERSONAL, PERSONAL)

    const state = useJournalStore.getState()
    expect(state.currentDate.getDate()).toBe(9)
    expect(state.mode).toBe('daily')
  })

  it('first fire falls back to today when the persisted date is unparseable', () => {
    useJournalStore.setState({
      currentDateBySpace: { [PERSONAL]: 'not-a-date' },
      modeBySpace: { [PERSONAL]: 'weekly' },
    })

    reconcileJournalOnSpaceChange(PERSONAL, PERSONAL)

    const state = useJournalStore.getState()
    expect(state.mode).toBe('weekly')
    const today = new Date()
    expect(state.currentDate.getFullYear()).toBe(today.getFullYear())
    expect(state.currentDate.getDate()).toBe(today.getDate())
  })

  it('mode set in space-A does not bleed into space-B', () => {
    // Space-A picks weekly, space-B keeps daily — switching back and
    // forth must not mutate the inactive space's mode.
    useSpaceStore.setState({ currentSpaceId: PERSONAL })
    useJournalStore.getState().setMode('weekly')

    useSpaceStore.setState({ currentSpaceId: WORK })
    // First time we visit Work, we get the default daily mode.
    expect(useJournalStore.getState().mode).toBe('daily')

    // Switch to monthly inside Work.
    useJournalStore.getState().setMode('monthly')

    useSpaceStore.setState({ currentSpaceId: PERSONAL })
    // Personal must still be weekly — Work's monthly didn't bleed back.
    expect(useJournalStore.getState().mode).toBe('weekly')

    useSpaceStore.setState({ currentSpaceId: WORK })
    expect(useJournalStore.getState().mode).toBe('monthly')
  })
})

describe('useJournalStore — the date follows today', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 31, 23, 50))
    useJournalStore.setState({ knownToday: '2026-12-31' })
    useSpaceStore.setState({ currentSpaceId: WORK })
    useJournalStore.getState().setCurrentDate(new Date())
    useSpaceStore.setState({ currentSpaceId: PERSONAL })
    useJournalStore.getState().setCurrentDate(new Date())
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('moves every space that stood on today to the new today', () => {
    vi.setSystemTime(new Date(2027, 0, 1, 7, 30))
    useJournalStore.getState().followToday()

    const state = useJournalStore.getState()
    expect(state.currentDate).toEqual(new Date(2027, 0, 1, 7, 30))
    expect(state.currentDateBySpace).toMatchObject({
      [PERSONAL]: '2027-01-01',
      [WORK]: '2027-01-01',
    })
  })

  it('leaves a day somebody stepped to, and moves the other space', () => {
    useJournalStore.getState().setCurrentDate(new Date(2026, 11, 24))
    vi.setSystemTime(new Date(2027, 0, 1, 7, 30))
    useJournalStore.getState().followToday()

    const state = useJournalStore.getState()
    expect(state.currentDate).toEqual(new Date(2026, 11, 24))
    expect(state.currentDateBySpace).toMatchObject({
      [PERSONAL]: '2026-12-24',
      [WORK]: '2027-01-01',
    })
  })

  it('leaves yesterday alone once somebody goes back to it on the new day', () => {
    vi.setSystemTime(new Date(2027, 0, 1, 7, 30))
    useJournalStore.getState().followToday()
    useJournalStore.getState().setCurrentDate(new Date(2026, 11, 31))
    useJournalStore.getState().followToday()

    expect(useJournalStore.getState().currentDateBySpace[PERSONAL]).toBe('2026-12-31')
  })

  it('a start on a later day does the same, from what was stored', async () => {
    useJournalStore.getState().setCurrentDate(new Date(2026, 11, 24))
    const stored = localStorage.getItem('agaric:journal') as string
    vi.setSystemTime(new Date(2027, 0, 4, 8))
    localStorage.setItem('agaric:journal', stored)
    await useJournalStore.persist.rehydrate()

    expect(useJournalStore.getState().currentDateBySpace).toMatchObject({
      [PERSONAL]: '2026-12-24',
      [WORK]: '2027-01-04',
    })
  })
})
