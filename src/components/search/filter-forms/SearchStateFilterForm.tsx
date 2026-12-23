/**
 * `state:` / `not-state:` builder form.
 *
 * The State vocabulary is now the SINGLE canonical
 * task-state set shared with the backlink "Status" form via
 * `components/filters/forms/stateVocabulary.ts` (value set sourced from
 * `STATE_VALUES`, with translated labels). Emits a `state` or `notState`
 * `FilterToken` with `span: [0, 0]` and closes the popover.
 */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { FilterForm } from '@/components/filters/forms/FilterForm'
import { FilterValueSelect } from '@/components/filters/forms/FilterValueSelect'
import {
  STATE_FILTER_VALUES,
  useStateFilterOptions,
} from '@/components/filters/forms/stateVocabulary'
import { IncludeExcludeToggle } from '@/components/search/filter-forms/IncludeExcludeToggle'
import type { FilterToken } from '@/lib/search-query'

export interface SearchStateFilterFormProps {
  onAddFilter: (token: FilterToken) => void
}

export function SearchStateFilterForm({
  onAddFilter,
}: SearchStateFilterFormProps): React.ReactElement {
  const { t } = useTranslation()
  const stateOptions = useStateFilterOptions()
  const [value, setValue] = useState<string>(STATE_FILTER_VALUES[0])
  const [negate, setNegate] = useState(false)

  function submit() {
    const token: FilterToken = negate
      ? { kind: 'notState', value, span: [0, 0] }
      : { kind: 'state', value, span: [0, 0] }
    onAddFilter(token)
  }

  return (
    <FilterForm canAdd onAdd={submit} data-testid="state-filter-form">
      <IncludeExcludeToggle
        negate={negate}
        onChange={setNegate}
        label={t('search.filterHelper.matchMode')}
        includeLabel={t('search.filterHelper.include')}
        excludeLabel={t('search.filterHelper.exclude')}
      />
      <FilterValueSelect
        options={stateOptions}
        value={value}
        onValueChange={setValue}
        ariaLabel={t('search.filterHelper.stateValueLabel')}
      />
    </FilterForm>
  )
}
