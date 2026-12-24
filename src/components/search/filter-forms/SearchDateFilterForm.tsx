/**
 * `due:` / `scheduled:` / `edited:` builder form (no not- variant).
 *
 * The shapes, selectable via a mode toggle:
 *  - Named bucket — `DATE_BUCKET_VALUES` (today / overdue / …), or the
 *    `LAST_EDITED_BUCKETS` words for `edited`; `raw` is the word.
 *  - Days, `edited` only — a number of days; `raw` is `7d`.
 *  - Comparison — a `DateOp` (`<` / `<=` / `=` / `>=` / `>`) + an ISO
 *    `YYYY-MM-DD` date; `raw` is `${op}${date}`.
 *
 * The emitted token's `raw` mirrors the parser/serialiser canonical form
 * exactly (see `tokenSource` / `register.ts`).
 */

import type React from 'react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { FilterForm } from '@/components/filters/forms/FilterForm'
import { DateField } from '@/components/properties/DateField'
import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { DATE_BUCKET_VALUES } from '@/hooks/useAutocompleteSources'
import { LAST_EDITED_BUCKETS, parseEditedValue } from '@/lib/last-edited'
import type { DateOp, FilterToken, NamedDateRange } from '@/lib/search-query'

const DATE_OPS: readonly DateOp[] = ['<', '<=', '=', '>=', '>'] as const
const EDITED_WORDS = LAST_EDITED_BUCKETS.map(({ word }) => word)

type Shape = 'bucket' | 'days' | 'op'

export interface SearchDateFilterFormProps {
  /** Which token kind to build. */
  kind: 'due' | 'scheduled' | 'edited'
  onAddFilter: (token: FilterToken) => void
}

export function SearchDateFilterForm({
  kind,
  onAddFilter,
}: SearchDateFilterFormProps): React.ReactElement {
  const { t } = useTranslation()
  const [shape, setShape] = useState<Shape>('bucket')
  const [bucket, setBucket] = useState<string>('today')
  const [days, setDays] = useState('7')
  const [op, setOp] = useState<DateOp>('=')
  const [date, setDate] = useState('')

  const raw = { bucket, days: `${days}d`, op: `${op}${date}` }[shape]
  const token = buildToken()
  const errorId = useId()
  const daysInvalid = days !== '' && token === null

  /** The token the fields spell, or null while they are not complete. */
  function buildToken(): FilterToken | null {
    const span: [number, number] = [0, 0]
    if (kind === 'edited') {
      const value = parseEditedValue(raw)
      return value && { kind, value, raw, span }
    }
    if (shape === 'bucket') {
      return { kind, value: { kind: 'named', name: bucket as NamedDateRange }, raw, span }
    }
    if (date === '') return null
    return { kind, value: { kind: 'op', op, date }, raw, span }
  }

  return (
    <FilterForm
      canAdd={token !== null}
      onAdd={() => token && onAddFilter(token)}
      data-testid="date-filter-form"
    >
      <Select value={shape} onValueChange={(v) => setShape(v as Shape)}>
        <SelectTrigger size="sm" aria-label={t('search.filterHelper.dateShapeLabel')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="bucket">{t('search.filterHelper.dateShapeBucket')}</SelectItem>
          {kind === 'edited' && (
            <SelectItem value="days">{t('search.filterHelper.daysValueLabel')}</SelectItem>
          )}
          <SelectItem value="op">{t('search.filterHelper.dateShapeOp')}</SelectItem>
        </SelectContent>
      </Select>

      {shape === 'bucket' && (
        <Select value={bucket} onValueChange={setBucket}>
          <SelectTrigger size="sm" aria-label={t('search.filterHelper.dateBucketLabel')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(kind === 'edited' ? EDITED_WORDS : DATE_BUCKET_VALUES).map((b) => (
              <SelectItem key={b} value={b}>
                {b}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {shape === 'days' && (
        <div>
          <Input
            size="sm"
            type="number"
            min={1}
            value={days}
            onChange={(e) => setDays(e.target.value)}
            aria-label={t('search.filterHelper.daysValueLabel')}
            aria-invalid={daysInvalid}
            aria-describedby={daysInvalid ? errorId : undefined}
          />
          {daysInvalid && (
            <FieldError id={errorId}>{t('search.filterHelper.daysInvalid')}</FieldError>
          )}
        </div>
      )}
      {shape === 'op' && (
        <div className="flex gap-2">
          <Select value={op} onValueChange={(v) => setOp(v as DateOp)}>
            <SelectTrigger
              size="sm"
              className="w-20"
              aria-label={t('search.filterHelper.dateOpLabel')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DATE_OPS.map((o) => (
                <SelectItem key={o} value={o}>
                  {o}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <DateField
            inSheet
            value={date}
            onPick={setDate}
            className="flex-1"
            ariaLabel={t('search.filterHelper.dateValueLabel')}
          />
        </div>
      )}
    </FilterForm>
  )
}
