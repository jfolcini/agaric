/** CreatedForm — created after one day, before another, or between the two. */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { FilterForm } from '@/components/filters/forms/FilterForm'
import { DateField } from '@/components/properties/DateField'

export function CreatedForm({
  initial,
  onAdd,
}: {
  initial?: { after: string | null; before: string | null } | undefined
  onAdd: (after: string | null, before: string | null) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const [after, setAfter] = useState(initial?.after ?? '')
  const [before, setBefore] = useState(initial?.before ?? '')
  const fields = [
    { label: t('pageBrowser.filter.createdAfterLabel'), value: after, set: setAfter },
    { label: t('pageBrowser.filter.createdBeforeLabel'), value: before, set: setBefore },
  ]
  return (
    <FilterForm
      canAdd={after !== '' || before !== ''}
      onAdd={() => onAdd(after || null, before || null)}
      saves={initial !== undefined}
    >
      {fields.map(({ label, value, set }) => (
        <label key={label} className="flex flex-col gap-1 text-xs">
          {label}
          <DateField
            inSheet
            value={value}
            onPick={set}
            onClear={value === '' ? undefined : () => set('')}
            ariaLabel={label}
          />
        </label>
      ))}
    </FilterForm>
  )
}
