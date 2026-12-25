/**
 * GroupKeyField — picks what results are grouped by: one of the fixed keys, a
 * property, or a date by day, week or month.
 */

import type React from 'react'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { PropertyKeySelect } from '@/components/filters/forms/PropertyKeySelect'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { DateBucketUnit, DateField, GroupKey } from '@/lib/bindings'

const GROUP_KEYS = ['Tag', 'Page', 'State', 'BlockType', 'Priority'] as const

const DATE_FIELDS: readonly DateField[] = ['due', 'scheduled', 'created', 'lastEdited']

const DATE_UNITS: readonly DateBucketUnit[] = ['day', 'week', 'month']

/** The date grouping the option starts from; the two Selects beside it refine it. */
const DEFAULT_DATE_BUCKET: GroupKey = { type: 'DateBucket', source: 'due', unit: 'week' }

const NONE = '__none__'

/** The key an option starts from. */
function keyOf(value: string): GroupKey | null {
  if (value === NONE) return null
  if (value === 'Property') return { type: 'Property', key: '' }
  if (value === 'DateBucket') return DEFAULT_DATE_BUCKET
  return { type: value as (typeof GROUP_KEYS)[number] }
}

export function GroupKeyField({
  label,
  value,
  onChange,
  nested = false,
  testId,
}: {
  label: string
  value: GroupKey | null
  onChange: (key: GroupKey | null) => void
  /** The second key: its pickers carry its label, or they read as the first key's. */
  nested?: boolean
  testId: string
}): React.ReactElement {
  const { t } = useTranslation()
  const id = useId()
  const named = (name: string): string => (nested ? `${label}: ${name}` : name)
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id} size="xs">
        {label}
      </Label>
      <Select value={value?.type ?? NONE} onValueChange={(next) => onChange(keyOf(next))}>
        <SelectTrigger id={id} size="sm" data-testid={testId}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>{t('advancedQuery.group.none')}</SelectItem>
          {GROUP_KEYS.map((key) => (
            <SelectItem key={key} value={key}>
              {t(`advancedQuery.group.${key.charAt(0).toLowerCase()}${key.slice(1)}`)}
            </SelectItem>
          ))}
          <SelectItem value="Property">{t('advancedQuery.group.property')}</SelectItem>
          <SelectItem value="DateBucket">{t('advancedQuery.group.dateBucket')}</SelectItem>
        </SelectContent>
      </Select>
      {value?.type === 'Property' && (
        <PropertyKeySelect
          className="w-40"
          value={value.key}
          onChange={(key) => onChange({ type: 'Property', key })}
          aria-label={named(t('advancedQuery.group.propertyKeyLabel'))}
          data-testid={`${testId}-property-key`}
        />
      )}
      {value?.type === 'DateBucket' && (
        <div className="flex items-center gap-2" data-testid={`${testId}-date`}>
          <Select
            value={value.source}
            onValueChange={(source) => onChange({ ...value, source: source as DateField })}
          >
            <SelectTrigger size="sm" aria-label={named(t('advancedQuery.group.dateSourceLabel'))}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DATE_FIELDS.map((field) => (
                <SelectItem key={field} value={field}>
                  {t(`advancedQuery.group.dateSource.${field}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={value.unit}
            onValueChange={(unit) => onChange({ ...value, unit: unit as DateBucketUnit })}
          >
            <SelectTrigger size="sm" aria-label={named(t('advancedQuery.group.dateUnitLabel'))}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DATE_UNITS.map((unit) => (
                <SelectItem key={unit} value={unit}>
                  {t(`advancedQuery.group.dateUnit.${unit}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  )
}
