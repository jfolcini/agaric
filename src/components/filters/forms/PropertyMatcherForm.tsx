/**
 * PropertyMatcherForm — a property, then the filters the page it holds has to
 * pass.
 */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { PropertyKeySelect } from '@/components/filters/forms/PropertyKeySelect'

export function PropertyMatcherForm({
  renderEditor,
}: {
  renderEditor: (key: string) => React.ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  const [key, setKey] = useState('')
  return (
    <div className="flex flex-col gap-2">
      <PropertyKeySelect
        value={key}
        onChange={setKey}
        aria-label={t('pageBrowser.filter.propertyKeyPlaceholder')}
      />
      {key !== '' && renderEditor(key)}
    </div>
  )
}
