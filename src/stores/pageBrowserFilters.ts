/**
 * Pages view filter chips, per space and persisted. Out of component
 * state because opening the editor unmounts the view and reset them, and a
 * space switch leaked one space's chips into another; persisted so they last
 * as long as the graph view's filters. A space with no stored slice reads as
 * `DEFAULT_PAGE_FILTERS`; a stored `[]` is the user having removed it.
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import type { FilterPrimitive } from '@/lib/bindings'
import { JOURNAL_PAGE_GLOB } from '@/lib/date-utils'
import type { PageFilterWithKey } from '@/lib/filters/page-filter-with-key'
import { safePersistStorage } from '@/lib/safe-persist-storage'
import { LEGACY_SPACE_KEY } from '@/stores/space'

interface PageBrowserFiltersState {
  /** Per-space active chip lists, keyed by space id (`__legacy__` for no-space). */
  filtersBySpace: Record<string, PageFilterWithKey[]>
  /** Per-space id of the saved view last opened or saved, which the list's changes can go back into. */
  viewBySpace: Record<string, string>
  /** Monotonic source of the React-key-only `_addId`, so chip keys stay unique across mounts. */
  nextAddId: number
  /** Append a chip to the space's list, de-duping structurally-identical chips. */
  addFilter: (spaceKey: string, filter: FilterPrimitive) => void
  /** Remove the chip at `index` from the space's list. */
  removeFilter: (spaceKey: string, index: number) => void
  /** Say which saved view the list on screen comes from. */
  setLoadedView: (spaceId: string | null, viewId: string) => void
  /** Clear every chip for the space, which then comes from no view (no-op when already empty). */
  clearFilters: (spaceKey: string) => void
  /**
   * The chips of a folder opened from a page's path, shown in place of the space's own and not
   * kept: while they show, every action here is on them.
   */
  folder: { spaceKey: string; chipId: number; filters: PageFilterWithKey[] } | null
  /** Narrow the list to the paths matching `pattern`, beside the journal chip, until `leaveFolder`. */
  showFolder: (spaceKey: string, pattern: string) => void
  /** Show the space's own chips again. */
  leaveFolder: () => void
}

export const EXCLUDE_JOURNAL_PAGES_FILTER = {
  type: 'PathGlob',
  pattern: JOURNAL_PAGE_GLOB,
  exclude: true,
} as const satisfies FilterPrimitive

export function isExcludeJournalPagesFilter(filter: FilterPrimitive): boolean {
  return filter.type === 'PathGlob' && filter.exclude && filter.pattern === JOURNAL_PAGE_GLOB
}

/**
 * Stable default for an absent slice: a fresh array per call would fail
 * `Object.is` and re-render every consumer. `_addId` 0 is never minted, as
 * `addFilter` pre-increments.
 */
const DEFAULT_PAGE_FILTERS: readonly PageFilterWithKey[] = Object.freeze([
  { ...EXCLUDE_JOURNAL_PAGES_FILTER, _addId: 0 },
])

/** Light structural check; a full `FilterPrimitive` match is not worth duplicating here. */
function isPageFilterWithKeyLike(value: unknown): value is PageFilterWithKey {
  if (value === null || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return typeof v['type'] === 'string' && typeof v['_addId'] === 'number'
}

/**
 * Coerce a persisted value into a valid `filtersBySpace`, dropping non-array
 * slices and entries that do not look like a chip. An empty slice is kept:
 * dropping it would bring the default back.
 */
function coerceFiltersBySpace(raw: unknown): Record<string, PageFilterWithKey[]> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: Record<string, PageFilterWithKey[]> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(value)) continue
    out[key] = value.filter(isPageFilterWithKeyLike)
  }
  return out
}

/** Coerce an arbitrary persisted `nextAddId` into a non-negative integer, defaulting to 0. */
function coerceNextAddId(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0
}

/**
 * Coerce a whole persisted blob field by field. Both `migrate` and `merge`
 * call it: zustand runs `migrate` only on a version mismatch, so a corrupt blob
 * with the current version reaches `merge` raw. Idempotent.
 */
function coercePersistedPageBrowserFilters(
  persisted: unknown,
): Pick<PageBrowserFiltersState, 'filtersBySpace' | 'viewBySpace' | 'nextAddId'> {
  const blob = (persisted != null && typeof persisted === 'object' ? persisted : {}) as Record<
    string,
    unknown
  >
  return {
    filtersBySpace: coerceFiltersBySpace(blob['filtersBySpace']),
    // Only ever looked up and compared with a view's id, so its values need no check.
    viewBySpace: { ...(blob['viewBySpace'] as Record<string, string> | undefined) },
    nextAddId: coerceNextAddId(blob['nextAddId']),
  }
}

function filtersForKey(state: PageBrowserFiltersState, spaceKey: string): PageFilterWithKey[] {
  if (state.folder?.spaceKey === spaceKey) return state.folder.filters
  return state.filtersBySpace[spaceKey] ?? (DEFAULT_PAGE_FILTERS as PageFilterWithKey[])
}

/** What to set for the space's chips to be `filters`: the folder's while one shows, unless its own chip went. */
function withFilters(
  state: PageBrowserFiltersState,
  spaceKey: string,
  filters: PageFilterWithKey[],
): Partial<PageBrowserFiltersState> {
  const { folder } = state
  if (folder?.spaceKey !== spaceKey) {
    return { filtersBySpace: { ...state.filtersBySpace, [spaceKey]: filters } }
  }
  const shown = filters.some((filter) => filter._addId === folder.chipId)
  return { folder: shown ? { ...folder, filters } : null }
}

/** The id of the saved view the space's chips come from; a folder's come from none. */
export function selectLoadedView(
  state: PageBrowserFiltersState,
  spaceId: string | null,
): string | undefined {
  const spaceKey = spaceId ?? LEGACY_SPACE_KEY
  return state.folder?.spaceKey === spaceKey ? undefined : state.viewBySpace[spaceKey]
}

/** Per-space chips; a null space maps to `__legacy__`, an absent slice to the stable default. */
export function selectPageFiltersForSpace(
  state: PageBrowserFiltersState,
  spaceId: string | null,
): PageFilterWithKey[] {
  return filtersForKey(state, spaceId ?? LEGACY_SPACE_KEY)
}

export const usePageBrowserFiltersStore = create<PageBrowserFiltersState>()(
  persist(
    (set) => ({
      filtersBySpace: {},
      viewBySpace: {},
      folder: null,
      nextAddId: 0,
      addFilter: (spaceKey, filter) =>
        set((state) => {
          const current = filtersForKey(state, spaceKey)
          // A structurally identical chip would AND a condition with itself.
          const incoming = JSON.stringify(filter)
          if (current.some(({ _addId, ...rest }) => JSON.stringify(rest) === incoming)) {
            return state
          }
          const nextAddId = state.nextAddId + 1
          return {
            nextAddId,
            ...withFilters(state, spaceKey, [...current, { ...filter, _addId: nextAddId }]),
          }
        }),
      removeFilter: (spaceKey, index) =>
        set((state) => {
          const current = filtersForKey(state, spaceKey)
          return withFilters(
            state,
            spaceKey,
            current.filter((_, i) => i !== index),
          )
        }),
      clearFilters: (spaceKey) =>
        set((state) => {
          const current = filtersForKey(state, spaceKey)
          if (current.length === 0) return state
          if (state.folder?.spaceKey === spaceKey) return withFilters(state, spaceKey, [])
          const { [spaceKey]: _cleared, ...viewBySpace } = state.viewBySpace
          return { viewBySpace, ...withFilters(state, spaceKey, []) }
        }),
      setLoadedView: (spaceId, viewId) =>
        set((state) => {
          const spaceKey = spaceId ?? LEGACY_SPACE_KEY
          // The space's own chips, back once the folder is left, do not come from its view.
          return state.folder?.spaceKey === spaceKey
            ? state
            : { viewBySpace: { ...state.viewBySpace, [spaceKey]: viewId } }
        }),
      showFolder: (spaceKey, pattern) =>
        set((state) => {
          const nextAddId = state.nextAddId + 1
          return {
            nextAddId,
            folder: {
              spaceKey,
              chipId: nextAddId,
              filters: [
                ...filtersForKey(state, spaceKey).filter(isExcludeJournalPagesFilter),
                { type: 'PathGlob', pattern, exclude: false, _addId: nextAddId },
              ],
            },
          }
        }),
      leaveFolder: () => set((state) => (state.folder === null ? state : { folder: null })),
    }),
    {
      name: 'agaric:page-browser-filters',
      version: 1,
      storage: safePersistStorage,
      // The counter persists too: restarting from 0 would collide with rehydrated chips.
      partialize: (state) => ({
        filtersBySpace: state.filtersBySpace,
        viewBySpace: state.viewBySpace,
        nextAddId: state.nextAddId,
      }),
      // A corrupt blob must not crash PageBrowser on a non-array slice or turn
      // `nextAddId` into string concatenation.
      migrate: (persisted, _version) => coercePersistedPageBrowserFilters(persisted),
      merge: (persisted, current) => ({
        ...current,
        ...coercePersistedPageBrowserFilters(persisted),
      }),
    },
  ),
)

/** Drop the space's journal chip, so a journal page revealed in the Pages view shows. */
export function removeExcludeJournalPagesFilter(spaceId: string | null): void {
  usePageBrowserFiltersStore.getState().leaveFolder()
  const state = usePageBrowserFiltersStore.getState()
  const index = selectPageFiltersForSpace(state, spaceId).findIndex(isExcludeJournalPagesFilter)
  if (index !== -1) state.removeFilter(spaceId ?? LEGACY_SPACE_KEY, index)
}
