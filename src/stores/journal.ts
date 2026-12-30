/**
 * Journal store: mode, date and scroll targets of the journal view. The flat
 * `currentDate` / `mode` mirror the active space's slots in
 * `currentDateBySpace` / `modeBySpace`, which are what persist; a fresh space
 * starts on today in `daily` mode.
 */

import {
  addDays,
  addMonths,
  addWeeks,
  isAfter,
  isBefore,
  isSameMonth,
  isWithinInterval,
  startOfDay,
} from 'date-fns'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import { getMaxJournalDate, getWeekRange, MIN_JOURNAL_DATE } from '@/lib/date-utils'
import { safePersistStorage } from '@/lib/safe-persist-storage'
import { createPerSpaceSlice } from '@/stores/createPerSpaceSlice'

export type JournalMode = 'daily' | 'weekly' | 'monthly' | 'agenda' | 'stream'
export type JournalPanel = 'due' | 'references' | 'done'

interface JournalStore {
  mode: JournalMode
  currentDate: Date
  /** Last-active date per space, as `YYYY-MM-DD`: a `Date` does not survive JSON. */
  currentDateBySpace: Record<string, string>
  /** Last-active mode per space. */
  modeBySpace: Record<string, JournalMode>
  /** The mode each space went to its Agenda from, where *Journal* in the sidebar returns. */
  modeBeforeAgendaBySpace: Record<string, JournalMode>
  /** How many days back from today each space's Stream has loaded this session: Back to one of them needs them all. */
  streamDaysBySpace: Record<string, number>
  /** The day the store last knew as today: a date that stands on it moves to the next one. */
  knownToday: string
  /** Date string (YYYY-MM-DD) to scroll into view after render, or null. */
  scrollToDate: string | null
  /** Panel to scroll to after navigating to daily view, or null. */
  scrollToPanel: JournalPanel | null
  /** Today was asked for: its blank line, once it shows, takes the caret (`useCaretInBlankToday`). */
  caretInBlankToday: boolean
  setMode: (mode: JournalMode) => void
  /** Set the mode, and the date where one is given: Week opens on today where it holds it. */
  openMode: (mode: JournalMode, date?: Date) => void
  setCurrentDate: (date: Date) => void
  /** Go one period back (-1) or on (1), where `journalStep` finds one. */
  step: (delta: -1 | 1) => void
  navigateToDate: (date: Date, mode: JournalMode) => void
  /** Set currentDate and request a scroll to a specific date section. */
  goToDateAndScroll: (date: Date, scrollTarget: string) => void
  /** Navigate to daily view for a date and scroll to a specific panel. */
  goToDateAndPanel: (date: Date, panel: JournalPanel) => void
  /**
   * Jump to today. Week and Month go to the period today is in and scroll to it;
   * with today on the screen, as from the agenda and the stream, which have no day to
   * scroll to, Today lands on today's daily page, where the writing happens.
   */
  goToToday: () => void
  /** On a new day, move the date of every space that stood on today to the new today. */
  followToday: () => void
  clearScrollTarget: () => void
}

/** Format a Date as a local-time `YYYY-MM-DD` string (matches `formatDate`). */
function dateToISO(d: Date): string {
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** A `YYYY-MM-DD` string as a local-time Date, or `null` when malformed or not a calendar date. */
export function parseISODate(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  // Validate before constructing: `new Date(2026, 12, 45)` silently wraps.
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return null
  const date = new Date(year, month - 1, day)
  // Catch a day overflow (Feb 30 → Mar 2).
  if (date.getMonth() !== month - 1 || date.getDate() !== day) return null
  return date
}

const JOURNAL_MODES: ReadonlySet<string> = new Set<JournalMode>([
  'daily',
  'weekly',
  'monthly',
  'agenda',
  'stream',
])

/** Whether the week is scrolled to where the name of `day` is off the screen. */
function isOffScreen(day: string): boolean {
  const heading = document.querySelector(`#journal-${day} h2`)
  const pane = heading?.closest('[data-slot="main-content"]')
  if (!heading || !pane) return false
  const { top, bottom } = pane.getBoundingClientRect()
  const at = heading.getBoundingClientRect().top
  return at < top - 1 || at > bottom - HEADING_HEIGHT
}

/** A day's heading, with the phone's bottom bar that can lie over it. */
const HEADING_HEIGHT = 96

const ADD_PERIOD: Partial<Record<JournalMode, (date: Date, amount: number) => Date>> = {
  daily: addDays,
  weekly: addWeeks,
  monthly: addMonths,
}

/**
 * The date one period before (-1) or after (1) `date`, or `null` past the journal's ends, and in
 * the agenda and the stream, which show no date to step from.
 */
export function journalStep(mode: JournalMode, date: Date, delta: -1 | 1): Date | null {
  const day = startOfDay(date)
  const inside =
    delta < 0 ? isAfter(day, MIN_JOURNAL_DATE) : isBefore(day, startOfDay(getMaxJournalDate()))
  return inside ? (ADD_PERIOD[mode]?.(date, delta) ?? null) : null
}

/** The day the week of `date` opens on: today, or `null` for its top, where its first day is too. */
function weekOpensOn(date: Date): string | null {
  const { start, end } = getWeekRange(date)
  const today = dateToISO(new Date())
  return dateToISO(start) < today && today <= dateToISO(end) ? today : null
}

/** Coerce a persisted value into a `Record<string, string>`, dropping values that are not calendar dates. */
function coerceDateBySpace(raw: unknown): Record<string, string> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string' && parseISODate(value) !== null) out[key] = value
  }
  return out
}

/** Coerce a persisted value into a `Record<string, JournalMode>`. */
function coerceModeBySpace(raw: unknown): Record<string, JournalMode> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: Record<string, JournalMode> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string' && JOURNAL_MODES.has(value)) out[key] = value as JournalMode
  }
  return out
}

/** The stored dates on a new day: one that stood on the day that was today moves with it. */
function onToday(
  { currentDateBySpace, knownToday }: Pick<JournalStore, 'currentDateBySpace' | 'knownToday'>,
  today: string,
): Pick<JournalStore, 'currentDateBySpace' | 'knownToday'> {
  const moved = Object.entries(currentDateBySpace).map(([space, date]) => [
    space,
    date === knownToday ? today : date,
  ])
  return { currentDateBySpace: Object.fromEntries(moved), knownToday: today }
}

/**
 * Coerce a whole persisted blob field by field. Both `migrate` and
 * `merge` call it: zustand runs `migrate` only on a version mismatch, so a
 * corrupt blob with the current version reaches `merge` raw. Idempotent.
 */
function coercePersistedJournal(
  persisted: unknown,
): Pick<
  JournalStore,
  'currentDateBySpace' | 'modeBySpace' | 'modeBeforeAgendaBySpace' | 'knownToday'
> {
  const blob = (persisted != null && typeof persisted === 'object' ? persisted : {}) as Record<
    string,
    unknown
  >
  return {
    currentDateBySpace: coerceDateBySpace(blob['currentDateBySpace']),
    modeBySpace: coerceModeBySpace(blob['modeBySpace']),
    modeBeforeAgendaBySpace: coerceModeBySpace(blob['modeBeforeAgendaBySpace']),
    // '' stands on no date: a blob from before the field keeps its dates.
    knownToday: typeof blob['knownToday'] === 'string' ? blob['knownToday'] : '',
  }
}

function beforeAgenda(state: JournalStore, key: string): Record<string, JournalMode> {
  const mode = state.modeBySpace[key]
  return mode === undefined || mode === 'agenda'
    ? state.modeBeforeAgendaBySpace
    : { ...state.modeBeforeAgendaBySpace, [key]: mode }
}

/**
 * Per-space slice of the `{ date, mode }` pair, which flush and pull together.
 * It carries a real `Date`, narrowed to `YYYY-MM-DD` only in the map.
 * `seedOnSwitch`: a fresh space's slice is seeded with today and `daily`, so a
 * later flush round-trips even if the view is never touched.
 */
const journalSlice = createPerSpaceSlice<JournalStore, { date: Date; mode: JournalMode }>({
  readMirror: (state) => ({ date: state.currentDate, mode: state.mode }),
  writeMirror: (value) => ({ currentDate: value.date, mode: value.mode }),
  getSlice: (state, key) => {
    const iso = state.currentDateBySpace[key]
    const mode = state.modeBySpace[key]
    // Absent only when neither field is stored; one alone keeps its value and
    // defaults the other.
    if (iso === undefined && mode === undefined) return undefined
    return {
      date: (iso === undefined ? null : parseISODate(iso)) ?? new Date(),
      mode: mode ?? 'daily',
    }
  },
  setSlice: (state, key, value) => ({
    currentDateBySpace: { ...state.currentDateBySpace, [key]: dateToISO(value.date) },
    modeBySpace: { ...state.modeBySpace, [key]: value.mode },
    ...(value.mode === 'agenda' && {
      modeBeforeAgendaBySpace: beforeAgenda(state, key),
    }),
  }),
  fallback: () => ({ date: new Date(), mode: 'daily' }),
  seedOnSwitch: true,
  // The previous space's scroll targets would confuse the incoming view.
  onSwitch: () => {
    useJournalStore.setState({ scrollToDate: null, scrollToPanel: null })
  },
})

export const useJournalStore = create<JournalStore>()(
  persist(
    (set, get) => ({
      mode: 'daily',
      currentDate: new Date(),
      currentDateBySpace: {},
      modeBySpace: {},
      modeBeforeAgendaBySpace: {},
      streamDaysBySpace: {},
      knownToday: dateToISO(new Date()),
      scrollToDate: null,
      scrollToPanel: null,
      caretInBlankToday: false,
      setMode: (mode) =>
        set((state) => journalSlice.applyActive(state, { date: state.currentDate, mode })),
      openMode: (mode, date) => {
        const { mode: from, currentDate, navigateToDate } = get()
        const opened = date ?? currentDate
        // Week again, from another view, is left where it was.
        if (mode === 'weekly' && (date !== undefined || from !== mode)) {
          set({ scrollToDate: weekOpensOn(opened) })
        }
        navigateToDate(opened, mode)
      },
      setCurrentDate: (date) =>
        set((state) => journalSlice.applyActive(state, { date, mode: state.mode })),
      step: (delta) => {
        const { mode, currentDate, setCurrentDate } = get()
        const date = journalStep(mode, currentDate, delta)
        if (date !== null) setCurrentDate(date)
      },
      navigateToDate: (date, mode) =>
        set((state) => journalSlice.applyActive(state, { date, mode })),
      goToDateAndScroll: (date, scrollTarget) =>
        set((state) => ({
          ...journalSlice.applyActive(state, { date, mode: state.mode }),
          scrollToDate: scrollTarget,
        })),
      goToDateAndPanel: (date, panel) =>
        set((state) => ({
          ...journalSlice.applyActive(state, { date, mode: 'daily' }),
          scrollToPanel: panel,
        })),
      goToToday: () => {
        const { mode, currentDate, navigateToDate, goToDateAndScroll, setCurrentDate } = get()
        const today = new Date()
        const elsewhere =
          mode === 'weekly'
            ? !isWithinInterval(today, getWeekRange(currentDate)) || isOffScreen(dateToISO(today))
            : mode === 'monthly' && !isSameMonth(today, currentDate)
        if (elsewhere) {
          goToDateAndScroll(today, dateToISO(today))
          return
        }
        if (mode === 'daily') setCurrentDate(today)
        else navigateToDate(today, 'daily')
        set({ caretInBlankToday: true })
      },
      followToday: () =>
        set((state) => {
          const now = new Date()
          const today = dateToISO(now)
          if (state.knownToday === today) return state
          const stood = dateToISO(state.currentDate) === state.knownToday
          return { ...onToday(state, today), ...(stood && { currentDate: now }) }
        }),
      clearScrollTarget: () => set({ scrollToDate: null, scrollToPanel: null }),
    }),
    {
      name: 'agaric:journal',
      version: 1,
      storage: safePersistStorage,
      // Only the slices persist: the flat fields are their derived mirror, and
      // a `Date` does not survive JSON.
      partialize: (state) => ({
        currentDateBySpace: state.currentDateBySpace,
        modeBySpace: state.modeBySpace,
        modeBeforeAgendaBySpace: state.modeBeforeAgendaBySpace,
        knownToday: state.knownToday,
      }),
      // Both coerce: zustand calls `migrate` only on a version mismatch and
      // hands a same-version blob straight to `merge`. Without
      // `migrate`, a version bump would discard every space's date and mode.
      migrate: (persisted, _version) => coercePersistedJournal(persisted),
      merge: (persisted, current) => {
        const stored = coercePersistedJournal(persisted)
        return { ...current, ...stored, ...onToday(stored, dateToISO(new Date())) }
      },
    },
  ),
)

/**
 * The space-change reconcile, exported because its first-fire path runs once
 * at import and is otherwise unreachable from tests.
 */
export const reconcileJournalOnSpaceChange = journalSlice.attach(useJournalStore)

// The app started in Week, which opens as from its tab.
if (useJournalStore.getState().mode === 'weekly') {
  useJournalStore.setState((state) => ({ scrollToDate: weekOpensOn(state.currentDate) }))
}
