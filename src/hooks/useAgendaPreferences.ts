/**
 * useAgendaPreferences — localStorage persistence for the agenda's grouping and
 * sorting, and for its filters, which opening a task would otherwise reset. The
 * filters are kept per space: a tag filter names tags of one space.
 */

import { useState } from 'react'

import type { AgendaGroupBy, AgendaSortBy } from '@/lib/agenda-sort'
import { type AgendaFilter, ALL_DIMENSIONS } from '@/lib/filter-dimension-metadata'
import { useLocalStoragePreference } from '@/lib/local-storage-preference'
import {
  PREFERENCES,
  readPreference,
  removePreference,
  usePreference,
  writePreference,
} from '@/lib/preferences'
import { LEGACY_SPACE_KEY } from '@/stores/space'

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

/**
 * The Agenda grouped by page and sorted by state until #7603, and each device
 * stored that pair on its first visit, so exactly that pair is no choice.
 */
function dropOldDefault(): void {
  if (readPreference(PREFERENCES.agendaOldDefaultDropped)) return
  writePreference(PREFERENCES.agendaOldDefaultDropped, true)
  if (
    readPreference(PREFERENCES.agendaGroupBy) !== 'page' ||
    readPreference(PREFERENCES.agendaSortBy) !== 'state'
  )
    return
  removePreference(PREFERENCES.agendaGroupBy)
  removePreference(PREFERENCES.agendaSortBy)
}

export function useAgendaPreferences(spaceId: string | null): AgendaPreferences {
  // Before the reads below.
  useState(dropOldDefault)
  const [filters, setFilters] = useLocalStoragePreference<AgendaFilter[]>(
    `agaric:agenda:filters:${spaceId ?? LEGACY_SPACE_KEY}`,
    DEFAULT_AGENDA_FILTERS,
    filtersOptions,
  )
  const [groupBy, setGroupBy] = usePreference(PREFERENCES.agendaGroupBy)
  const [sortBy, setSortBy] = usePreference(PREFERENCES.agendaSortBy)

  return { filters, setFilters, groupBy, sortBy, setGroupBy, setSortBy }
}
