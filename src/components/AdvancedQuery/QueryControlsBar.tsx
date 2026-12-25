/**
 * QueryControlsBar — the advanced-query controls.
 *
 * Sits under the filter builder in the query form and exposes the engine capabilities that
 * were already shipped but unreachable from the UI:
 *
 *   - Full-text term (debounced) → `AdvancedQueryRequest.fulltext`.
 *   - Multi-key sort → `AdvancedQueryRequest.sort` (each `SortKey` is a labelled
 *     `SortColumn`, a `Property` key, or `Relevance` — only offered when a full-text term is set,
 *     since the engine rejects `Relevance` without `fulltext`).
 *   - Group-by → `AdvancedQueryRequest.groupBy` (None default, one of the
 *     single-dimension `GroupKey`s, a `Property` key, or a `DateBucket`
 *     source × unit pair).
 *   - Aggregates → `AdvancedQueryRequest.aggregates` (op + optional column target).
 *   - View: list or board; the board only for a group key that has one, or for
 *     none, where it groups by state.
 *
 * Controls are inline form rows (not behind a popover) so they
 * stay keyboard-reachable and screen-reader-labelled; every control owns an
 * explicit `<Label htmlFor>`. State lives in the per-space advanced-query store;
 * this component is a controlled view over that working set.
 */

import { X } from 'lucide-react'
import type React from 'react'
import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { PropertyKeySelect } from '@/components/filters/forms/PropertyKeySelect'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useDebouncedCallback } from '@/hooks/useDebouncedCallback'
import type {
  AggOp,
  AggregateColumn,
  AggregateSpec,
  DateBucketUnit,
  DateField,
  GroupKey,
  GroupSpec,
  SortColumn,
  SortKey,
  SortSource,
} from '@/lib/bindings'
import type { QueryViewMode } from '@/stores/advancedQuery'

/** The labelled, closed set of `SortColumn`s offered in the sort source picker. */
const SORT_COLUMNS: readonly SortColumn[] = [
  'created',
  'lastEdited',
  'position',
  'priority',
  'title',
  'content',
  'taskState',
  'dueDate',
  'scheduledDate',
]

/** The single-dimension `GroupKey`s offered in the group-by picker (None = no grouping). */
const GROUP_KEYS = ['Tag', 'Page', 'State', 'BlockType', 'Priority'] as const
type SimpleGroupKeyType = (typeof GROUP_KEYS)[number]

/** The `DateField` sources offered for a `DateBucket` grouping, in display order. */
const DATE_FIELDS: readonly DateField[] = ['due', 'scheduled', 'created', 'lastEdited']

/** The `DateBucketUnit`s offered for a `DateBucket` grouping, in display order. */
const DATE_UNITS: readonly DateBucketUnit[] = ['day', 'week', 'month']

/** The `DateBucket` grouping seeded when the option is picked (the two Selects refine it). */
const DEFAULT_DATE_BUCKET: GroupKey = { type: 'DateBucket', source: 'due', unit: 'week' }

/** The aggregate operators offered in the op picker, in display order. */
const AGG_OPS: readonly AggOp[] = ['count', 'sum', 'avg', 'min', 'max']

/** The aggregate column targets offered (`none` = `COUNT(*)` / no target). */
const AGG_COLUMNS: readonly AggregateColumn[] = ['priority', 'position']

/** Sentinel option value for "no group-by / no target" (Select needs a string). */
const NONE = '__none__'
/**
 * Sentinel value encoding the `Property` variant in the sort, aggregate
 * target and group-by Selects (mirrors `RELEVANCE` below for
 * `SortSource`). Selecting it reveals the property picker; the emitted
 * target / group key is `{ type: 'Property', key }` once a key is picked.
 */
const PROPERTY = '__property__'
/** Sentinel group-by value encoding the `DateBucket` variant (source + unit Selects). */
const DATE_BUCKET = '__date__'
/** Sentinel `SortSource` value encoding the Relevance variant in the Select. */
const RELEVANCE = '__relevance__'

export interface QueryControlsBarProps {
  /** Current full-text term (controlled). */
  fulltext: string
  /** Set the full-text term (already debounced upstream is NOT required; this debounces). */
  onFulltextChange: (value: string) => void
  /** Current ordered sort keys (controlled). */
  sort: SortKey[]
  onSortChange: (sort: SortKey[]) => void
  /** Current grouping directive (controlled). */
  groupBy: GroupSpec | null
  onGroupByChange: (groupBy: GroupSpec | null) => void
  /** Current aggregate specs (controlled). */
  aggregates: AggregateSpec[]
  onAggregatesChange: (aggregates: AggregateSpec[]) => void
  /** The layout on screen (controlled). */
  view: QueryViewMode
  onViewChange: (view: QueryViewMode) => void
  /** Whether the current group key has a board. */
  boardAvailable: boolean
}

/** Serialise a `SortSource` to a stable Select option value. */
function sortSourceValue(source: SortSource): string {
  if (source.type === 'Relevance') return RELEVANCE
  return source.type === 'Property' ? PROPERTY : source.name
}

export function QueryControlsBar({
  fulltext,
  onFulltextChange,
  sort,
  onSortChange,
  groupBy,
  onGroupByChange,
  aggregates,
  onAggregatesChange,
  view,
  onViewChange,
  boardAvailable: keyHasBoard,
}: QueryControlsBarProps): React.ReactElement {
  const { t } = useTranslation()
  const fulltextId = useId()
  const groupId = useId()
  const viewId = useId()
  const groupKey = groupBy?.key
  const boardAvailable = groupKey == null || keyHasBoard

  // Local mirror of the full-text input so typing is responsive while the
  // committed value is debounced into the store.
  const [fulltextDraft, setFulltextDraft] = useState(fulltext)
  // Re-sync the local mirror when the committed value changes from outside
  // (e.g. a space switch resets `fulltext` to the new space's value) so the
  // input never shows a stale term while the query sends a different one.
  // While typing this is a no-op: the prop only changes once the debounced
  // commit lands, at which point it already equals the draft.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- resyncs the debounced input mirror when the committed `fulltext` prop changes externally (space switch); deriving it would discard in-flight typing; see #4407
    setFulltextDraft(fulltext)
  }, [fulltext])
  const debounced = useDebouncedCallback(onFulltextChange, 300)
  const hasFulltext = fulltext.trim() !== ''

  // The `Relevance` sort source is only valid with a full-text term
  // (the engine rejects `Relevance` without `fulltext`) and its SelectItem is
  // gated on `hasFulltext`. When the user empties the full-text input, any
  // existing `{type:'Relevance'}` sort key would otherwise leave the Select
  // blank (its option is gone) AND send an engine-rejected request. Reconcile
  // the committed sort array down to the same safe default the "add sort key"
  // action uses (`Column`/`created`) so the control stays in-vocabulary and the
  // query stays valid. Deriving the reconciliation here (over inline render
  // side-effects) mirrors the existing `fulltextDraft` sync-effect pattern.
  useEffect(() => {
    if (hasFulltext) return
    if (!sort.some((key) => key.source.type === 'Relevance')) return
    onSortChange(
      sort.map((key) =>
        key.source.type === 'Relevance'
          ? { ...key, source: { type: 'Column', name: 'created' } }
          : key,
      ),
    )
  }, [hasFulltext, sort, onSortChange])

  const handleFulltext = (value: string): void => {
    setFulltextDraft(value)
    debounced.schedule(value)
  }

  // --- Sort -----------------------------------------------------------------
  const addSortKey = (): void => {
    onSortChange([...sort, { source: { type: 'Column', name: 'created' }, desc: false }])
  }
  const removeSortKey = (index: number): void => {
    onSortChange(sort.filter((_, i) => i !== index))
  }
  const putSortSource = (index: number, source: SortSource): void => {
    onSortChange(sort.map((k, i) => (i === index ? { ...k, source } : k)))
  }
  const setSortSource = (index: number, value: string): void => {
    putSortSource(
      index,
      value === RELEVANCE
        ? { type: 'Relevance' }
        : value === PROPERTY
          ? { type: 'Property', key: '' }
          : { type: 'Column', name: value as SortColumn },
    )
  }
  const setSortDir = (index: number, value: string): void => {
    onSortChange(sort.map((k, i) => (i === index ? { ...k, desc: value === 'desc' } : k)))
  }

  // --- Group-by -------------------------------------------------------------
  const handleGroupBy = (value: string): void => {
    if (value === NONE) {
      onGroupByChange(null)
      return
    }
    const key: GroupKey =
      value === PROPERTY
        ? { type: 'Property', key: '' }
        : value === DATE_BUCKET
          ? DEFAULT_DATE_BUCKET
          : { type: value as SimpleGroupKeyType }
    onGroupByChange({ key })
  }
  const setGroupPropertyKey = (key: string): void => {
    onGroupByChange({ key: { type: 'Property', key } })
  }
  const setGroupDate = (patch: { source?: DateField; unit?: DateBucketUnit }): void => {
    if (groupKey?.type !== 'DateBucket') return
    onGroupByChange({ key: { ...groupKey, ...patch } })
  }
  const groupValue: string =
    groupKey == null
      ? NONE
      : groupKey.type === 'Property'
        ? PROPERTY
        : groupKey.type === 'DateBucket'
          ? DATE_BUCKET
          : groupKey.type

  // --- Aggregates -----------------------------------------------------------
  const addAggregate = (): void => {
    onAggregatesChange([...aggregates, { op: 'count', target: null }])
  }
  const removeAggregate = (index: number): void => {
    onAggregatesChange(aggregates.filter((_, i) => i !== index))
  }
  const setAggOp = (index: number, value: string): void => {
    onAggregatesChange(aggregates.map((a, i) => (i === index ? { ...a, op: value as AggOp } : a)))
  }
  const setAggTarget = (index: number, value: string): void => {
    // Selecting "Property" seeds an empty key, which the property picker beside
    // it fills in (`setAggTargetKey`).
    const target: AggregateSpec['target'] =
      value === NONE
        ? null
        : value === PROPERTY
          ? { type: 'Property', key: '' }
          : { type: 'Column', name: value as AggregateColumn }
    onAggregatesChange(aggregates.map((a, i) => (i === index ? { ...a, target } : a)))
  }
  const setAggTargetKey = (index: number, key: string): void => {
    onAggregatesChange(
      aggregates.map((a, i) =>
        i === index && a.target?.type === 'Property'
          ? { ...a, target: { type: 'Property', key } }
          : a,
      ),
    )
  }
  const aggTargetValue = (spec: AggregateSpec): string =>
    spec.target != null ? (spec.target.type === 'Column' ? spec.target.name : PROPERTY) : NONE

  const viewHint = [
    view === 'table' && groupBy != null && t('advancedQuery.view.tableHint'),
    !boardAvailable && t('advancedQuery.view.boardHint'),
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <fieldset className="advanced-query-controls flex flex-col gap-3 border-0 p-0 m-0">
      <legend className="sr-only">{t('advancedQuery.controlsLabel')}</legend>
      {/* Full-text */}
      <div className="flex flex-col gap-1">
        <Label htmlFor={fulltextId} size="xs">
          {t('advancedQuery.fulltext.label')}
        </Label>
        <Input
          id={fulltextId}
          type="search"
          value={fulltextDraft}
          placeholder={t('advancedQuery.fulltext.placeholder')}
          onChange={(e) => handleFulltext(e.target.value)}
          data-testid="advanced-query-fulltext"
        />
      </div>

      {/* Sort */}
      <div className="flex flex-col gap-1" data-testid="advanced-query-sort">
        <span className="text-xs font-medium text-muted-foreground" id={`${fulltextId}-sort`}>
          {t('advancedQuery.sort.label')}
        </span>
        <ul aria-labelledby={`${fulltextId}-sort`} className="flex flex-col gap-1">
          {sort.map((key, index) => {
            const sourceVal = sortSourceValue(key.source)
            return (
              <li
                // oxlint-disable-next-line react/no-array-index-key -- engine-typed `SortKey[]` (no id, can hold duplicate source/dir pairs); rows are positional and the whole array is replaced on edit, so index is the stable identity here
                key={index}
                className="flex flex-wrap items-center gap-2"
                data-testid="advanced-query-sort-row"
              >
                <Select value={sourceVal} onValueChange={(v) => setSortSource(index, v)}>
                  <SelectTrigger
                    size="sm"
                    className="min-w-0 flex-1"
                    aria-label={t('advancedQuery.sort.sourceLabel')}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SORT_COLUMNS.map((col) => (
                      <SelectItem key={col} value={col}>
                        {t(`advancedQuery.sort.column.${col}`)}
                      </SelectItem>
                    ))}
                    <SelectItem value={PROPERTY}>{t('advancedQuery.group.property')}</SelectItem>
                    {hasFulltext && (
                      <SelectItem value={RELEVANCE}>{t('advancedQuery.sort.relevance')}</SelectItem>
                    )}
                  </SelectContent>
                </Select>
                {key.source.type === 'Property' && (
                  <PropertyKeySelect
                    // Below `sm` the key takes a line of its own, as a summary's does.
                    className="w-40 max-sm:order-last max-sm:w-full"
                    value={key.source.key}
                    onChange={(property) =>
                      putSortSource(index, { type: 'Property', key: property })
                    }
                    aria-label={t('advancedQuery.sort.propertyKeyLabel')}
                  />
                )}
                <Select
                  value={key.desc ? 'desc' : 'asc'}
                  onValueChange={(v) => setSortDir(index, v)}
                >
                  <SelectTrigger
                    size="sm"
                    className="min-w-0 flex-1"
                    aria-label={t('advancedQuery.sort.dirLabel')}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="asc">{t('advancedQuery.sort.asc')}</SelectItem>
                    <SelectItem value="desc">{t('advancedQuery.sort.desc')}</SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => removeSortKey(index)}
                  aria-label={t('advancedQuery.sort.remove')}
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </Button>
              </li>
            )
          })}
        </ul>
        {/* Under its rows, at the column's start, as a group's Add filter is. */}
        <Button variant="outline" size="xs" onClick={addSortKey} className="self-start">
          {t('advancedQuery.sort.add')}
        </Button>
      </div>

      {/* Group-by */}
      <div className="flex flex-col gap-1">
        <Label htmlFor={groupId} size="xs">
          {t('advancedQuery.group.label')}
        </Label>
        <Select value={groupValue} onValueChange={handleGroupBy}>
          <SelectTrigger id={groupId} size="sm" data-testid="advanced-query-group">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>{t('advancedQuery.group.none')}</SelectItem>
            {GROUP_KEYS.map((key) => (
              <SelectItem key={key} value={key}>
                {t(`advancedQuery.group.${key.charAt(0).toLowerCase()}${key.slice(1)}`)}
              </SelectItem>
            ))}
            <SelectItem value={PROPERTY}>{t('advancedQuery.group.property')}</SelectItem>
            <SelectItem value={DATE_BUCKET}>{t('advancedQuery.group.dateBucket')}</SelectItem>
          </SelectContent>
        </Select>
        {groupKey?.type === 'Property' && (
          <PropertyKeySelect
            className="w-40"
            value={groupKey.key}
            onChange={setGroupPropertyKey}
            aria-label={t('advancedQuery.group.propertyKeyLabel')}
            data-testid="advanced-query-group-property-key"
          />
        )}
        {groupKey?.type === 'DateBucket' && (
          <div className="flex items-center gap-2" data-testid="advanced-query-group-date">
            <Select
              value={groupKey.source}
              onValueChange={(v) => setGroupDate({ source: v as DateField })}
            >
              <SelectTrigger size="sm" aria-label={t('advancedQuery.group.dateSourceLabel')}>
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
              value={groupKey.unit}
              onValueChange={(v) => setGroupDate({ unit: v as DateBucketUnit })}
            >
              <SelectTrigger size="sm" aria-label={t('advancedQuery.group.dateUnitLabel')}>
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

      {/* View */}
      <div className="flex flex-col items-start gap-1">
        <span className="text-xs font-medium text-muted-foreground" id={viewId}>
          {t('advancedQuery.view.label')}
        </span>
        <ToggleGroup
          type="single"
          value={view}
          // Radix reports a press on the checked segment as ''.
          onValueChange={(v) => v !== '' && onViewChange(v as QueryViewMode)}
          aria-labelledby={viewId}
          aria-describedby={viewHint === '' ? undefined : `${viewId}-hint`}
        >
          <ToggleGroupItem value="list">{t('advancedQuery.view.list')}</ToggleGroupItem>
          <ToggleGroupItem value="table">{t('advancedQuery.view.table')}</ToggleGroupItem>
          <ToggleGroupItem value="board" disabled={!boardAvailable}>
            {t('advancedQuery.view.board')}
          </ToggleGroupItem>
        </ToggleGroup>
        {viewHint !== '' && (
          <p className="text-xs text-muted-foreground" id={`${viewId}-hint`}>
            {viewHint}
          </p>
        )}
      </div>

      {/* Aggregates */}
      <div className="flex flex-col gap-1" data-testid="advanced-query-aggregates">
        <span className="text-xs font-medium text-muted-foreground" id={`${fulltextId}-aggregates`}>
          {t('advancedQuery.aggregate.label')}
        </span>
        <ul aria-labelledby={`${fulltextId}-aggregates`} className="flex flex-col gap-1">
          {aggregates.map((spec, index) => (
            <li
              // oxlint-disable-next-line react/no-array-index-key -- engine-typed `AggregateSpec[]` (no id, can hold duplicate op/target pairs); rows are positional and the whole array is replaced on edit, so index is the stable identity here
              key={index}
              className="flex flex-wrap items-center gap-2"
              data-testid="advanced-query-aggregate-row"
            >
              <Select value={spec.op} onValueChange={(v) => setAggOp(index, v)}>
                <SelectTrigger
                  size="sm"
                  // Shares the first line, so the row's wrap moves only the key down.
                  className="min-w-0 flex-1"
                  aria-label={t('advancedQuery.aggregate.opLabel')}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {AGG_OPS.map((op) => (
                    <SelectItem key={op} value={op}>
                      {t(`advancedQuery.aggregate.op.${op}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={aggTargetValue(spec)} onValueChange={(v) => setAggTarget(index, v)}>
                <SelectTrigger
                  size="sm"
                  className="min-w-0 flex-1"
                  aria-label={t('advancedQuery.aggregate.targetLabel')}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>{t('advancedQuery.aggregate.target.none')}</SelectItem>
                  {AGG_COLUMNS.map((col) => (
                    <SelectItem key={col} value={col}>
                      {t(`advancedQuery.aggregate.target.${col}`)}
                    </SelectItem>
                  ))}
                  {/* `AggregateTarget::Property`: the only
                      summable target anyone actually wants (`priority`/`position`
                      are closed, fixed-purpose columns). Paired with the
                      `agg_target_expr` engine fix so `sum`/`avg` over a
                      `number`-declared property reads `value_num`, not just
                      `value_text`. */}
                  <SelectItem value={PROPERTY}>
                    {t('advancedQuery.aggregate.target.property')}
                  </SelectItem>
                </SelectContent>
              </Select>
              {spec.target?.type === 'Property' && (
                <PropertyKeySelect
                  // Below `sm` the key takes a line of its own, under the two pickers.
                  className="w-40 max-sm:order-last max-sm:w-full"
                  value={spec.target.key}
                  onChange={(key) => setAggTargetKey(index, key)}
                  aria-label={t('advancedQuery.aggregate.propertyKeyLabel')}
                />
              )}
              <Button
                variant="ghost"
                size="xs"
                onClick={() => removeAggregate(index)}
                aria-label={t('advancedQuery.aggregate.remove')}
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
        <Button variant="outline" size="xs" onClick={addAggregate} className="self-start">
          {t('advancedQuery.aggregate.add')}
        </Button>
      </div>
    </fieldset>
  )
}
