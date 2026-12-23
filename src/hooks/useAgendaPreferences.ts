/**
 * useAgendaPreferences — localStorage persistence for the agenda's grouping and
 * sorting, and for its filters, which opening a task would otherwise reset. The
 * filters are kept per space: a tag filter names tags of one space.
 *
 * Extracted from AgendaView.tsx. Migrated to the shared
 * `useLocalStoragePreference` hook in.
 */

import type { AgendaGroupBy, AgendaSortBy } from '@/lib/agenda-sort'
import { type AgendaFilter, ALL_DIMENSIONS } from '@/lib/filter-dimension-metadata'
import { useLocalStoragePreference } from '@/lib/local-storage-preference'
import { LEGACY_SPACE_KEY } from '@/stores/space'

const GROUP_BY_KEY = 'agaric:agenda:groupBy'
const SORT_BY_KEY = 'agaric:agenda:sortBy'

const VALID_GROUP_BY: ReadonlySet<string> = new Set(['date', 'priority', 'state', 'page', 'none'])
const VALID_SORT_BY: ReadonlySet<string> = new Set(['date', 'priority', 'state', 'page'])

/** Open tasks only: what the agenda opens on, and what *Clear filters* returns to. */
export const DEFAULT_AGENDA_FILTERS: AgendaFilter[] = [
  { dimension: 'status', values: ['TODO', 'DOING'] },
]

export interface AgendaPreferences {
  filters: AgendaFilter[]
  setFilters: (value: AgendaFilter[]) => void
  groupBy: AgendaGroupBy
  sortBy: AgendaSortBy
  setGroupBy: (value: AgendaGroupBy) => void
  setSortBy: (value: AgendaSortBy) => void
}

// Stored format is the bare value (e.g. `date`, not `"date"`) — predates
// And must keep parsing existing on-disk preferences.
const groupByOptions = {
  parse: (raw: string): AgendaGroupBy => {
    if (VALID_GROUP_BY.has(raw)) return raw as AgendaGroupBy
    throw new Error('invalid groupBy')
  },
  serialize: (v: AgendaGroupBy): string => v,
  source: 'useAgendaPreferences',
}

const sortByOptions = {
  parse: (raw: string): AgendaSortBy => {
    if (VALID_SORT_BY.has(raw)) return raw as AgendaSortBy
    throw new Error('invalid sortBy')
  },
  serialize: (v: AgendaSortBy): string => v,
  source: 'useAgendaPreferences',
}

/** Whether a stored filter is one; a stored `null` throws, which the hook takes as a no too. */
const isAgendaFilter = ({ dimension, values }: AgendaFilter): boolean =>
  ALL_DIMENSIONS.includes(dimension) &&
  Array.isArray(values) &&
  values.every((v) => typeof v === 'string')

const filtersOptions = {
  validate: (value: AgendaFilter[]): boolean => Array.isArray(value) && value.every(isAgendaFilter),
  // The filter bar's React keys ride on its filters and restart with the app.
  serialize: (value: AgendaFilter[]): string =>
    JSON.stringify(value.map(({ dimension, values }) => ({ dimension, values }))),
  source: 'useAgendaPreferences',
}

export function useAgendaPreferences(spaceId: string | null): AgendaPreferences {
  const [filters, setFilters] = useLocalStoragePreference<AgendaFilter[]>(
    `agaric:agenda:filters:${spaceId ?? LEGACY_SPACE_KEY}`,
    DEFAULT_AGENDA_FILTERS,
    filtersOptions,
  )
  const [groupBy, setGroupBy] = useLocalStoragePreference<AgendaGroupBy>(
    GROUP_BY_KEY,
    'page',
    groupByOptions,
  )
  const [sortBy, setSortBy] = useLocalStoragePreference<AgendaSortBy>(
    SORT_BY_KEY,
    'state',
    sortByOptions,
  )

  return { filters, setFilters, groupBy, sortBy, setGroupBy, setSortBy }
}
