/** CreatedForm — created after one day, before another, or between the two. */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { FilterForm } from '@/components/filters/forms/FilterForm'
import { Input } from '@/components/ui/input'

export function CreatedForm({
  onAdd,
}: {
  onAdd: (after: string | null, before: string | null) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const [after, setAfter] = useState('')
  const [before, setBefore] = useState('')
  const fields = [
    { label: t('pageBrowser.filter.createdAfterLabel'), value: after, set: setAfter },
    { label: t('pageBrowser.filter.createdBeforeLabel'), value: before, set: setBefore },
  ]
  return (
    <FilterForm
      canAdd={after !== '' || before !== ''}
      onAdd={() => onAdd(after || null, before || null)}
    >
      {fields.map(({ label, value, set }) => (
        <label key={label} className="flex flex-col gap-1 text-xs">
          {label}
          <Input
            size="sm"
            type="date"
            value={value}
            onChange={(e) => set(e.target.value)}
            aria-label={label}
          />
        </label>
      ))}
    </FilterForm>
  )
}
