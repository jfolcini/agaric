/**
 * AgendaFilterBuilder -- pill-based filter builder for the agenda view.
 *
 * Controlled component: parent owns `filters` state.
 * Renders active filters as removable chips and the *Add filter* menu
 * (`AddFilterMenu`): a dimension, then its values via checkboxes or a
 * search.  Chips are editable via click (opens an inline popover).
 */

import type { TFunction } from 'i18next'
import type { LucideIcon } from 'lucide-react'
import type React from 'react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { priorityLabel } from '@/components/editor/PriorityBadge'
import { type AddFilterItem, AddFilterMenu } from '@/components/filters/AddFilterMenu'
import { FILTER_ICONS } from '@/components/filters/filter-icons'
import { FilterBar } from '@/components/filters/FilterBar'
import { FilterForm } from '@/components/filters/forms/FilterForm'
import { TagSearchList } from '@/components/filters/forms/TagSearchList'
import { ChoiceValuePicker } from '@/components/properties/ChoiceValuePicker'
import { PropertyValuePicker } from '@/components/properties/PropertyValuePicker'
import { Button } from '@/components/ui/button'
import { FilterPill } from '@/components/ui/filter-pill'
import { InfoPopover } from '@/components/ui/info-popover'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { DEFAULT_AGENDA_FILTERS } from '@/hooks/useAgendaPreferences'
import {
  ALL_DIMENSIONS,
  type AgendaFilter,
  type AgendaFilterDimension,
  type DateChoice,
  DIMENSION_OPTIONS,
  dimensionLabel,
} from '@/lib/filter-dimension-metadata'
import { i18n } from '@/lib/i18n'
import { formatPropertyName } from '@/lib/property-utils'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Format a property filter's values for human-readable pill display.
 * Parses the colon-separated "key:value" format into "Key = value",
 * or just "Key" when no value is present, as the picker names it.
 */
function formatPropertyPill(values: string[], t: TFunction): string {
  if (values.length === 0) return ''
  const first = values[0]
  if (!first) return ''
  const colonIdx = first.indexOf(':')
  const name = formatPropertyName(colonIdx > 0 ? first.slice(0, colonIdx) : first, t)
  const value = colonIdx > 0 ? first.slice(colonIdx + 1) : ''
  if (value) return `${name} = ${value}`
  return name
}

/** The date choices, each stored by its English name: its words in the reader's language. */
const NAMED_WINDOWS: Record<DateChoice, [key: string, days?: number]> = {
  Today: ['agenda.today'],
  Overdue: ['agenda.overdue'],
  'This week': ['duePanel.tabThisWeek'],
  'This month': ['agendaFilter.thisMonth'],
  'Next 7 days': ['agendaFilter.nextDays', 7],
  'Next 14 days': ['agendaFilter.nextDays', 14],
  'Next 30 days': ['agendaFilter.nextDays', 30],
  'Last 7 days': ['agendaFilter.lastDays', 7],
  'Last 30 days': ['agendaFilter.lastDays', 30],
}

function dateChoiceLabel(choice: DateChoice): string {
  const [key, days] = NAMED_WINDOWS[choice]
  return i18n.t(key, { days })
}

/** What a choice is called: a priority as its badge calls it. */
function choiceLabel(dimension: AgendaFilterDimension, value: string): string {
  if (dimension === 'priority') return priorityLabel(value)
  // A date filter's values are its picker's choices.
  return dimension.endsWith('Date') ? dateChoiceLabel(value as DateChoice) : value
}

function choicePill({ dimension, values }: AgendaFilter): string {
  if (values.length === 0) return dimensionLabel(dimension)
  return `${dimensionLabel(dimension)}: ${values.map((v) => choiceLabel(dimension, v)).join(', ')}`
}

/**
 * Parse a property filter chip's first value into its key and whether it
 * carries a value (key:value) or is a bare is-set entry (key). Mirrors
 * the `key`/value split in `formatPropertyPill` and `agenda-filters.ts`.
 */
function parsePropertyEntry(values: string[]): { key: string; isSet: boolean } | null {
  const [first] = values
  if (!first) return null
  const colonIdx = first.indexOf(':')
  const key = colonIdx > 0 ? first.slice(0, colonIdx) : first
  return { key, isSet: colonIdx <= 0 }
}

/**
 * UI affordance for the OR-within-dimension subsumption the query
 * layer applies (`agenda-filters.ts`): when a property key has a bare
 * is-set entry, any same-key *valued* entry is subsumed (is-set is the strict
 * superset) and has no effect on results. The query side is already correct
 * and is NOT changed here; this only computes which property keys have an
 * is-set chip so the inert valued chips can be greyed/disabled in the UI.
 *
 * Returns the set of property keys that have at least one bare is-set chip.
 */
function collectIsSetPropertyKeys(filters: AgendaFilter[]): Set<string> {
  const keys = new Set<string>()
  for (const filter of filters) {
    if (filter.dimension !== 'property') continue
    const parsed = parsePropertyEntry(filter.values)
    if (parsed?.isSet) keys.add(parsed.key)
  }
  return keys
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

// Moved down to `@/lib/filter-dimension-metadata` (alongside
// `AgendaFilterDimension`, which it already depends on) so `lib/`-tier
// consumers can import it without reaching into `components/`. Re-exported
// here unchanged so every existing importer of this module keeps working.
export type { AgendaFilter } from '@/lib/filter-dimension-metadata'

/**
 * Filter augmented with a frontend-only `_addId` React key.
 *
 * Two `property` filters are a supported state (`property` is exempt from
 * the dimension dedup in the menu), so `key={filter.dimension}`
 * produced duplicate React keys and index-based edit/remove could target
 * the wrong chip after a re-render. Same pattern as `FilterPillRow`'s
 * `_addId` stamp: the marker rides along on the filter object
 * and is ignored everywhere else (agenda-filters reads dimension/values).
 */
export type AgendaFilterWithKey = AgendaFilter & { _addId: number }

let nextFilterAddId = 0
const filterAddIdFallback = new WeakMap<object, number>()

/**
 * Return the filter with a stable `_addId` stamp. Filters added through
 * `handleAdd` are stamped at creation; filters that arrive from props
 * without one (e.g. the default status filter in AgendaView, or test
 * fixtures) get a lazily assigned id via the WeakMap, which keeps the id
 * stable across renders for the same object identity.
 */
function ensureAddId(filter: AgendaFilter): AgendaFilterWithKey {
  const candidate = filter as Partial<AgendaFilterWithKey>
  if (typeof candidate._addId === 'number') return filter as AgendaFilterWithKey
  let id = filterAddIdFallback.get(filter)
  if (id === undefined) {
    id = ++nextFilterAddId
    filterAddIdFallback.set(filter, id)
  }
  return { ...filter, _addId: id }
}

/** The State filter the Agenda opens on. */
const isDefaultState = ({ dimension, values }: AgendaFilter): boolean =>
  DEFAULT_AGENDA_FILTERS.some((f) => f.dimension === dimension && f.values.join() === values.join())

export interface AgendaFilterBuilderProps {
  filters: AgendaFilter[]
  onFiltersChange: (filters: AgendaFilter[]) => void
  /** The view's own controls, after Clear all. */
  trailing?: React.ReactNode
}

// ---------------------------------------------------------------------------
// ValuePicker -- checkboxes for fixed choices, tag search for tag
// ---------------------------------------------------------------------------

interface ValuePickerProps {
  dimension: AgendaFilterDimension
  selected: string[]
  onChange: (values: string[]) => void
}

function ValuePicker({ dimension, selected, onChange }: ValuePickerProps): React.ReactElement {
  const meta = DIMENSION_OPTIONS[dimension]
  const label = dimensionLabel(dimension)
  const choices = typeof meta.choices === 'function' ? meta.choices() : meta.choices

  if (dimension === 'property') {
    return <PropertyValuePicker selected={selected} onChange={onChange} />
  }

  if (choices) {
    return (
      <ChoiceValuePicker
        choices={choices}
        nameOf={(choice) => choiceLabel(dimension, choice)}
        label={label}
        selected={selected}
        onChange={onChange}
      />
    )
  }

  return (
    <TagSearchList
      onSelect={(tag) => onChange([tag.name])}
      isSelected={(tag) => selected.includes(tag.name)}
    />
  )
}

// ---------------------------------------------------------------------------
// Add filter
// ---------------------------------------------------------------------------

/** Values picked for one dimension, added together. */
function ValuesForDimension({
  dimension,
  onAdd,
}: {
  dimension: AgendaFilterDimension
  onAdd: (values: string[]) => void
}): React.ReactElement {
  const [values, setValues] = useState<string[]>([])
  return (
    <FilterForm canAdd={values.length > 0} onAdd={() => onAdd(values)}>
      <ValuePicker dimension={dimension} selected={values} onChange={setValues} />
    </FilterForm>
  )
}

const ROWS: Record<AgendaFilterDimension, { icon: LucideIcon; exampleKey: string }> = {
  status: { icon: FILTER_ICONS.state, exampleKey: 'filterState.todo' },
  priority: { icon: FILTER_ICONS.priority, exampleKey: 'filters.example.priority' },
  dueDate: { icon: FILTER_ICONS.due, exampleKey: 'filters.example.dateNear' },
  scheduledDate: { icon: FILTER_ICONS.scheduled, exampleKey: 'filters.example.dateNear' },
  completedDate: { icon: FILTER_ICONS.completed, exampleKey: 'filters.example.lastEdited' },
  createdDate: { icon: FILTER_ICONS.created, exampleKey: 'filters.example.lastEdited' },
  tag: { icon: FILTER_ICONS.tag, exampleKey: 'filters.example.tag' },
  property: { icon: FILTER_ICONS.property, exampleKey: 'filters.example.property' },
}

/** One filter per dimension, so a used one is off; properties are told apart by their key. */
function agendaFilterItems(
  t: TFunction,
  used: ReadonlySet<AgendaFilterDimension>,
  onAdd: (filter: AgendaFilter) => void,
): AddFilterItem[] {
  return ALL_DIMENSIONS.map((dimension) => ({
    key: dimension,
    icon: ROWS[dimension].icon,
    label: dimensionLabel(dimension),
    example: t(ROWS[dimension].exampleKey),
    description: t(`filter.dimension.${dimension}.description`),
    disabled: dimension !== 'property' && used.has(dimension),
    form: (close) => (
      <ValuesForDimension
        dimension={dimension}
        onAdd={(values) => {
          onAdd({ dimension, values })
          close()
        }}
      />
    ),
  }))
}

// ---------------------------------------------------------------------------
// EditFilterPopover -- inline edit popover for an existing chip
// ---------------------------------------------------------------------------

interface EditFilterPopoverProps {
  filter: AgendaFilter
  onUpdate: (values: string[]) => void
  onRemove: () => void
  children: React.ReactNode
}

function EditFilterPopover({
  filter,
  onUpdate,
  onRemove,
  children,
}: EditFilterPopoverProps): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next && filter.values.length === 0) onRemove()
      }}
      sheetTitle={dimensionLabel(filter.dimension)}
    >
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="start" className="w-56" aria-label={dimensionLabel(filter.dimension)}>
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium">{dimensionLabel(filter.dimension)}</p>
          <ValuePicker dimension={filter.dimension} selected={filter.values} onChange={onUpdate} />
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              onRemove()
              setOpen(false)
            }}
            aria-label={t('agendaFilter.removeFilterLabel', {
              label: dimensionLabel(filter.dimension),
            })}
          >
            {t('agendaFilter.removeFilter')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function AgendaFilterBuilder({
  filters,
  onFiltersChange,
  trailing,
}: AgendaFilterBuilderProps): React.ReactElement {
  const { t } = useTranslation()
  const usedDimensions = new Set(filters.map((f) => f.dimension))

  // Property keys that carry a bare is-set chip. A same-key *valued*
  // chip is then subsumed by that is-set chip (OR-within-dimension) and has
  // no effect on results; it is greyed/disabled below so the user can see the
  // narrower selection is folded in rather than silently no-op'ing. The query
  // layer already applies this subsumption (agenda-filters.ts); this is
  // presentation-only.
  const isSetPropertyKeys = collectIsSetPropertyKeys(filters)

  const handleAdd = useCallback(
    (filter: AgendaFilter) => {
      // Stamp a per-add monotonic React key so the chip list's
      // `key={filter._addId}` is collision-free even when two `property`
      // filters coexist. `_addId` is frontend-only; agenda-filters reads
      // dimension/values and ignores the extra field.
      const stamped: AgendaFilterWithKey = { ...filter, _addId: ++nextFilterAddId }
      // Nothing is completed and open: the untouched State filter would leave no task.
      const kept =
        filter.dimension === 'completedDate'
          ? filters.map((f) => (isDefaultState(f) ? { ...ensureAddId(f), values: ['DONE'] } : f))
          : filters
      onFiltersChange([...kept, stamped])
    },
    [filters, onFiltersChange],
  )

  const handleRemove = useCallback(
    (index: number) => {
      onFiltersChange(filters.filter((_, i) => i !== index))
    },
    [filters, onFiltersChange],
  )

  const handleUpdate = useCallback(
    (index: number, values: string[]) => {
      // Stamp via ensureAddId BEFORE spreading: a prop-sourced filter
      // without `_addId` (e.g. AgendaView's default status filter) would
      // otherwise be replaced by a fresh object, miss the WeakMap, get a new
      // key, and remount the chip — closing the edit popover after every
      // value toggle. ensureAddId reuses the WeakMap id the render assigned,
      // so the key survives the edit.
      const next = filters.map((f, i) => (i === index ? { ...ensureAddId(f), values } : f))
      onFiltersChange(next)
    },
    [filters, onFiltersChange],
  )

  return (
    <fieldset
      className="agenda-filter-builder border-0 p-0 m-0"
      data-testid="agenda-filter-builder"
      aria-label={t('agendaFilter.agendaFilters')}
    >
      <legend className="sr-only">{t('agendaFilter.agendaFilters')}</legend>

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {filters.length === 1
          ? t('agendaFilter.filterAppliedOne')
          : t('agendaFilter.filtersApplied', { count: filters.length })}
      </div>

      <FilterBar
        hasChips={filters.length > 0}
        chips={
          <>
            <ul
              aria-label={t('agendaFilter.appliedFilters')}
              className="contents list-none m-0 p-0"
            >
              {filters.map((rawFilter, idx) => {
                // Key by the stamped `_addId`, not `filter.dimension`:
                // two `property` filters are a supported state, and duplicate
                // keys made React recycle the wrong chip after edit/remove.
                const filter = ensureAddId(rawFilter)
                const isProperty = filter.dimension === 'property'
                const pillLabel = isProperty
                  ? formatPropertyPill(filter.values, t)
                  : choicePill(filter)

                // A valued property chip is subsumed (and inert) when a
                // bare is-set chip exists for the same key. Grey/disable it and
                // put the reason behind an ⓘ beside it; it stays removable.
                const propEntry = isProperty ? parsePropertyEntry(filter.values) : null
                const isSubsumed =
                  propEntry !== null && !propEntry.isSet && isSetPropertyKeys.has(propEntry.key)
                const subsumedTitle = t('agendaFilter.valuedSubsumedByIsSet')
                const editLabel = t('agendaFilter.editFilter', { label: pillLabel })

                return (
                  <li key={filter._addId} className="contents">
                    <EditFilterPopover
                      filter={filter}
                      onUpdate={(values) => handleUpdate(idx, values)}
                      onRemove={() => handleRemove(idx)}
                    >
                      <FilterPill
                        label={pillLabel}
                        groupAriaLabel={editLabel}
                        onRemove={() => handleRemove(idx)}
                        removeAriaLabel={t('agendaFilter.removeFilterLabel', {
                          label: isProperty ? pillLabel : dimensionLabel(filter.dimension),
                        })}
                        className={isSubsumed ? 'opacity-50' : ''}
                        // Still clickable and removable, but flagged as inert to
                        // AT, with the reason in its name.
                        aria-disabled={isSubsumed || undefined}
                        aria-label={isSubsumed ? `${editLabel} — ${subsumedTitle}` : editLabel}
                      />
                    </EditFilterPopover>
                    {isSubsumed && (
                      <InfoPopover
                        variant="icon"
                        ariaLabel={t('agendaFilter.subsumedInfoLabel', { label: pillLabel })}
                        content={subsumedTitle}
                      />
                    )}
                  </li>
                )
              })}
            </ul>
            {filters.length >= 2 && (
              <span className="shrink-0 text-xs text-muted-foreground" aria-live="polite">
                {t('agendaFilter.combinedWithAnd')}
              </span>
            )}
          </>
        }
        addFilter={<AddFilterMenu items={agendaFilterItems(t, usedDimensions, handleAdd)} />}
        onClearAll={() => onFiltersChange([])}
        trailing={trailing}
      />
    </fieldset>
  )
}
