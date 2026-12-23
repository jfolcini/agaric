/**
 * stateVocabulary — the one task-state vocabulary of the filter forms: Search's
 * `state:` / `not-state:` and the references' `TodoState`. Its values are the
 * ones the `state:` parser and the search autocomplete read.
 */

import { useTranslation } from 'react-i18next'

import type { FilterChoice } from '@/components/filters/forms/FilterForm'
import { TASK_STATE_AUTOCOMPLETE_VALUES } from '@/lib/task-states'

export const STATE_FILTER_VALUES = TASK_STATE_AUTOCOMPLETE_VALUES

export type StateFilterValue = (typeof STATE_FILTER_VALUES)[number]

/** i18n key for a given canonical state value's user-facing label. */
const STATE_LABEL_KEYS: Record<StateFilterValue, string> = {
  TODO: 'filterState.todo',
  DOING: 'filterState.doing',
  DONE: 'filterState.done',
  CANCELLED: 'filterState.cancelled',
  none: 'filterState.none',
}

/** The vocabulary with translated labels. */
export function useStateFilterOptions(): FilterChoice[] {
  const { t } = useTranslation()
  return STATE_FILTER_VALUES.map((value) => ({ value, label: t(STATE_LABEL_KEYS[value]) }))
}
