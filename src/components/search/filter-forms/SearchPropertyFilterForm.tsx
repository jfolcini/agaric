/**
 * `prop:key=value` / `not-prop:key=value` builder form: a property picked by
 * name, a value typed, and an include/exclude toggle.
 *
 * The serialiser emits `prop:KEY="VALUE"` when VALUE contains whitespace and
 * the tokeniser reads it back, so spaces round-trip. A literal `"` inside VALUE
 * is rejected: the syntax has no escape for it.
 */

import type React from 'react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { FilterForm } from '@/components/filters/forms/FilterForm'
import { PropertyKeySelect } from '@/components/filters/forms/PropertyKeySelect'
import { IncludeExcludeToggle } from '@/components/search/filter-forms/IncludeExcludeToggle'
import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import type { FilterToken } from '@/lib/search-query'

export interface SearchPropertyFilterFormProps {
  onAddFilter: (token: FilterToken) => void
}

export function SearchPropertyFilterForm({
  onAddFilter,
}: SearchPropertyFilterFormProps): React.ReactElement {
  const { t } = useTranslation()
  const [key, setKey] = useState('')
  const [value, setValue] = useState('')
  const [negate, setNegate] = useState(false)

  const errorId = useId()

  const trimmed = value.trim()
  const invalid = trimmed.includes('"')

  function submit() {
    onAddFilter({ kind: negate ? 'notProp' : 'prop', key, value: trimmed, span: [0, 0] })
  }

  return (
    <FilterForm
      canAdd={key !== '' && trimmed !== '' && !invalid}
      onAdd={submit}
      data-testid="prop-filter-form"
    >
      <IncludeExcludeToggle
        negate={negate}
        onChange={setNegate}
        label={t('search.filterHelper.matchMode')}
        includeLabel={t('search.filterHelper.include')}
        excludeLabel={t('search.filterHelper.exclude')}
      />
      <PropertyKeySelect
        value={key}
        onChange={setKey}
        aria-label={t('search.filterHelper.propKeyLabel')}
      />
      <div>
        <Input
          size="sm"
          type="text"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={t('search.filterHelper.propValuePlaceholder')}
          aria-label={t('search.filterHelper.propValueLabel')}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? errorId : undefined}
        />
        {invalid && (
          <FieldError id={errorId}>{t('search.filterHelper.propValueInvalid')}</FieldError>
        )}
      </div>
    </FilterForm>
  )
}
