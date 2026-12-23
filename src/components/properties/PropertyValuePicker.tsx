import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { PropertyKeySelect } from '@/components/filters/forms/PropertyKeySelect'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export function PropertyValuePicker({
  selected,
  onChange,
}: {
  selected: string[]
  onChange: (values: string[]) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const [propertyKey, setPropertyKey] = useState(() => {
    if (selected.length > 0) {
      const first = selected[0] as string
      const colonIdx = first.indexOf(':')
      return colonIdx > 0 ? first.slice(0, colonIdx) : first
    }
    return ''
  })
  const [propertyValue, setPropertyValue] = useState(() => {
    if (selected.length > 0) {
      const first = selected[0] as string
      const colonIdx = first.indexOf(':')
      return colonIdx > 0 ? first.slice(colonIdx + 1) : ''
    }
    return ''
  })

  const change = (key: string, value: string) => {
    setPropertyKey(key)
    setPropertyValue(value)
    if (key) onChange([value ? `${key}:${value}` : key])
  }

  return (
    <div className="flex flex-col gap-2">
      <Label size="xs" muted={false} htmlFor="prop-filter-key">
        {t('agendaFilter.propertyKey')}
      </Label>
      <PropertyKeySelect
        id="prop-filter-key"
        value={propertyKey}
        onChange={(key) => change(key, propertyValue)}
      />
      <Label size="xs" muted={false} htmlFor="prop-filter-value">
        {t('agendaFilter.propertyValue')}
      </Label>
      <Input
        id="prop-filter-value"
        size="sm"
        placeholder={t('agendaFilter.propertyValuePlaceholder')}
        value={propertyValue}
        onChange={(e) => change(propertyKey, e.target.value)}
      />
    </div>
  )
}
