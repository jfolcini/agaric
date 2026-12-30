/** PathForm — a page path pattern. */

import type React from 'react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CheckRow, FilterForm } from '@/components/filters/forms/FilterForm'
import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { validateGlob } from '@/lib/search-query'

export function PathForm({
  errorOf,
  excludeLabel,
  initial,
  onAdd,
  'data-testid': testId,
}: {
  /** What else is wrong with a pattern on this surface, `null` when nothing is. */
  errorOf?: (pattern: string) => string | null
  /** With it, a row that turns the filter round. */
  excludeLabel?: string
  initial?: { pattern: string; exclude: boolean } | undefined
  onAdd: (pattern: string, exclude: boolean) => void
  'data-testid'?: string
}): React.ReactElement {
  const { t } = useTranslation()
  const [text, setText] = useState(initial?.pattern ?? '')
  const [exclude, setExclude] = useState(initial?.exclude ?? false)
  const errorId = useId()
  const pattern = text.trim()
  const error =
    pattern === ''
      ? null
      : (errorOf?.(pattern) ?? (validateGlob(pattern) ? t('errorCode.invalidGlob') : null))
  return (
    <FilterForm
      canAdd={pattern !== '' && error === null}
      onAdd={() => onAdd(pattern, exclude)}
      saves={initial !== undefined}
      data-testid={testId}
    >
      <div>
        <Input
          size="sm"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t('filters.pathPlaceholder')}
          aria-label={t('pageBrowser.filter.facetPath')}
          aria-invalid={error !== null || undefined}
          aria-describedby={error !== null ? errorId : undefined}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- the form opens on a press, and this field is what it asks for
          autoFocus
        />
        {error !== null && <FieldError id={errorId}>{error}</FieldError>}
      </div>
      {excludeLabel !== undefined && (
        <CheckRow label={excludeLabel} checked={exclude} onCheckedChange={setExclude} />
      )}
    </FilterForm>
  )
}
