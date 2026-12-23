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
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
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
import { isIsoDate } from '@/lib/search-query/is-iso-date'

const DATE_OPS: readonly DateOp[] = ['<', '<=', '=', '>=', '>'] as const
const EDITED_WORDS = LAST_EDITED_BUCKETS.map(({ word }) => word)

type Shape = 'bucket' | 'days' | 'op'

export interface SearchDateFilterFormProps {
  /** Which token kind to build. */
  kind: 'due' | 'scheduled' | 'edited'
  onAddFilter: (token: FilterToken) => void
  onBack: () => void
  /**
   * Initial builder shape — defaults to the named-bucket picker. Overridable
   * so a caller (and unit tests) can open directly into comparison mode; the
   * shape `<Select>` is controlled, which jsdom cannot drive, so exercising the
   * op-mode ISO validation otherwise has no entry point.
   */
  initialShape?: Shape
}

export function SearchDateFilterForm({
  kind,
  onAddFilter,
  onBack,
  initialShape = 'bucket',
}: SearchDateFilterFormProps): React.ReactElement {
  const { t } = useTranslation()
  const [shape, setShape] = useState<Shape>(initialShape)
  const [bucket, setBucket] = useState<string>('today')
  const [days, setDays] = useState('7')
  const [op, setOp] = useState<DateOp>('=')
  const [date, setDate] = useState('')

  // Move focus into the sub-form on open (see SearchStateFilterForm).
  const shapeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    shapeRef.current?.focus()
  }, [])

  const categoryLabel = {
    due: t('search.filterCategory.due'),
    scheduled: t('search.filterCategory.scheduled'),
    edited: t('search.filterCategory.lastEdited'),
  }[kind]

  const trimmedDate = date.trim()
  const raw = { bucket, days: `${days}d`, op: `${op}${trimmedDate}` }[shape]
  const token = buildToken()
  const errorId = useId()
  const daysInvalid = days !== '' && token === null
  const dateInvalid = trimmedDate !== '' && token === null

  /**
   * The token the fields spell, or null where the parser would refuse it: a
   * `type=date` input can degrade to a text field, so the date is checked with
   * the parser's own calendar-aware rule.
   */
  function buildToken(): FilterToken | null {
    const span: [number, number] = [0, 0]
    if (kind === 'edited') {
      const value = parseEditedValue(raw)
      return value && { kind, value, raw, span }
    }
    if (shape === 'bucket') {
      return { kind, value: { kind: 'named', name: bucket as NamedDateRange }, raw, span }
    }
    if (!isIsoDate(trimmedDate)) return null
    return { kind, value: { kind: 'op', op, date: trimmedDate }, raw, span }
  }

  return (
    <form
      data-testid="date-filter-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (token) onAddFilter(token)
      }}
    >
      <div className="text-sm font-medium">{categoryLabel}</div>
      <div className="mt-2 flex flex-col gap-2">
        <Select value={shape} onValueChange={(v) => setShape(v as Shape)}>
          <SelectTrigger
            ref={shapeRef}
            size="sm"
            aria-label={t('search.filterHelper.dateShapeLabel')}
          >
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
          <div>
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
              <Input
                size="sm"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="flex-1"
                aria-label={t('search.filterHelper.dateValueLabel')}
                aria-invalid={dateInvalid}
                aria-describedby={dateInvalid ? errorId : undefined}
              />
            </div>
            {dateInvalid && (
              <FieldError id={errorId} data-testid="date-filter-error">
                {t('search.filterHelper.dateInvalid')}
              </FieldError>
            )}
          </div>
        )}
      </div>
      <div className="mt-2 flex gap-2 justify-end">
        <Button type="button" variant="outline" size="sm" onClick={onBack}>
          {t('search.filterHelper.back')}
        </Button>
        <Button type="submit" size="sm" disabled={token === null}>
          {t('search.filterHelper.add')}
        </Button>
      </div>
    </form>
  )
}
