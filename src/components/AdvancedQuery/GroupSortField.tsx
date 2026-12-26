/** GroupSortField — the number groups are ordered by, and which way. */

import type { TFunction } from 'i18next'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { AggregateSpec, GroupSort } from '@/lib/bindings'

const COUNT = '__count__'

/** A summary by name, as `Sum (estimate)`. */
function summaryName({ op, target }: AggregateSpec, t: TFunction): string {
  const name =
    target == null
      ? t('advancedQuery.aggregate.target.none')
      : target.type === 'Column'
        ? t(`advancedQuery.aggregate.target.${target.name}`)
        : target.key || t('advancedQuery.aggregate.target.property')
  return `${t(`advancedQuery.aggregate.op.${op}`)} (${name})`
}

/** `sort` as text, as `Sum (estimate) ↓`; its absence is the count, most first. */
export function groupSortText(
  sort: GroupSort | null | undefined,
  aggregates: readonly AggregateSpec[],
  t: TFunction,
): string {
  const spec = aggregates[sort?.aggregate ?? -1]
  const name = spec ? summaryName(spec, t) : t('advancedQuery.group.sortCount')
  return `${name} ${(sort?.desc ?? true) ? '↓' : '↑'}`
}

export function GroupSortField({
  sort,
  aggregates,
  onChange,
}: {
  sort: GroupSort | null
  aggregates: readonly AggregateSpec[]
  onChange: (sort: GroupSort) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const { aggregate = null, desc = true } = sort ?? {}
  return (
    <div className="flex flex-col gap-1" data-testid="advanced-query-group-sort">
      <span className="text-xs font-medium text-muted-foreground">
        {t('advancedQuery.group.sortLabel')}
      </span>
      <div className="flex items-center gap-2">
        <Select
          value={aggregate === null ? COUNT : String(aggregate)}
          onValueChange={(next) =>
            onChange({ aggregate: next === COUNT ? null : Number(next), desc })
          }
        >
          <SelectTrigger size="sm" aria-label={t('advancedQuery.group.sortLabel')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={COUNT}>{t('advancedQuery.group.sortCount')}</SelectItem>
            {aggregates.map((spec, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- `AggregateSpec[]` has no id and can hold duplicates; the option's value is the index
              <SelectItem key={index} value={String(index)}>
                {summaryName(spec, t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={desc ? 'desc' : 'asc'}
          onValueChange={(next) => onChange({ aggregate, desc: next === 'desc' })}
        >
          <SelectTrigger size="sm" aria-label={t('advancedQuery.group.sortDirLabel')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="desc">{t('advancedQuery.sort.desc')}</SelectItem>
            <SelectItem value="asc">{t('advancedQuery.sort.asc')}</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  )
}
