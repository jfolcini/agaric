/**
 * `priority:` / `not-priority:` builder form.
 *
 * Priority vocabulary is `PRIORITY_LEVELS` plus the appended `none`
 * sentinel — mirrors `PRIORITY_VALUES` in `useAutocompleteSources`. Emits a
 * `priority` or `notPriority` `FilterToken` and closes the popover.
 */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { FilterForm } from '@/components/filters/forms/FilterForm'
import { FilterValueSelect } from '@/components/filters/forms/FilterValueSelect'
import { IncludeExcludeToggle } from '@/components/search/filter-forms/IncludeExcludeToggle'
import { PRIORITY_LEVELS } from '@/lib/priority-levels'
import type { FilterToken } from '@/lib/search-query'

const PRIORITY_VALUES: readonly string[] = [...PRIORITY_LEVELS, 'none']

export interface SearchPriorityFilterFormProps {
  onAddFilter: (token: FilterToken) => void
}

export function SearchPriorityFilterForm({
  onAddFilter,
}: SearchPriorityFilterFormProps): React.ReactElement {
  const { t } = useTranslation()
  const [value, setValue] = useState<string>(PRIORITY_VALUES[0] ?? 'none')
  const [negate, setNegate] = useState(false)

  function submit() {
    const token: FilterToken = negate
      ? { kind: 'notPriority', value, span: [0, 0] }
      : { kind: 'priority', value, span: [0, 0] }
    onAddFilter(token)
  }

  return (
    <FilterForm canAdd onAdd={submit} data-testid="priority-filter-form">
      <IncludeExcludeToggle
        negate={negate}
        onChange={setNegate}
        label={t('search.filterHelper.matchMode')}
        includeLabel={t('search.filterHelper.include')}
        excludeLabel={t('search.filterHelper.exclude')}
      />
      <FilterValueSelect
        options={PRIORITY_VALUES.map((p) => ({ value: p }))}
        value={value}
        onValueChange={setValue}
        ariaLabel={t('search.filterHelper.priorityValueLabel')}
      />
    </FilterForm>
  )
}
