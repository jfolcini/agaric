/**
 * BacklinkFilterBuilder -- pill-based filter builder for backlink queries.
 *
 * Controlled component: parent owns `filters` and `sort` state.
 * Renders active filters as removable pills and the *Add filter* menu.
 *
 * Filter pills are rendered by `FilterPillRow`; sort controls by
 * `FilterSortControls`. Both were extracted for testability.
 */

import type { TFunction } from 'i18next'
import type { LucideIcon } from 'lucide-react'
import type React from 'react'
import { lazy, Suspense, useCallback, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import type {
  BacklinkFilterKind,
  SourcePageOption,
} from '@/components/backlink-filter/BacklinkFilterForm'
import { type AddFilterItem, AddFilterMenu } from '@/components/filters/AddFilterMenu'
import { FILTER_ICONS } from '@/components/filters/filter-icons'
import { FilterBar } from '@/components/filters/FilterBar'
import { FilterPillRow, type FilterWithKey } from '@/components/filters/FilterPillRow'
import { FilterSortControls } from '@/components/filters/FilterSortControls'
import { Spinner } from '@/components/ui/spinner'
import type { BacklinkFilter, BacklinkSort } from '@/lib/bindings'
import { notify } from '@/lib/notify'

// Lazy: a form renders only after a press in the menu, so they load then
// instead of with every references panel.
const BacklinkFilterForm = lazy(() =>
  import('@/components/backlink-filter/BacklinkFilterForm').then((m) => ({
    default: m.BacklinkFilterForm,
  })),
)

const ROWS: readonly {
  kind: BacklinkFilterKind
  icon: LucideIcon
  label: string
  example: string
}[] = [
  {
    kind: 'tag',
    icon: FILTER_ICONS.tag,
    label: 'backlink.hasTagOption',
    example: 'filters.example.tag',
  },
  {
    kind: 'sourcePage',
    icon: FILTER_ICONS.sourcePage,
    label: 'backlink.sourcePageOption',
    example: 'filters.example.page',
  },
  {
    kind: 'property',
    icon: FILTER_ICONS.property,
    label: 'backlink.propertyOption',
    example: 'filters.example.property',
  },
  {
    kind: 'status',
    icon: FILTER_ICONS.state,
    label: 'backlink.statusOption',
    example: 'filterState.todo',
  },
  {
    kind: 'priority',
    icon: FILTER_ICONS.priority,
    label: 'backlink.priorityOption',
    example: 'filters.example.priority',
  },
  {
    kind: 'contains',
    icon: FILTER_ICONS.contains,
    label: 'backlink.containsOption',
    example: 'filters.example.text',
  },
  {
    kind: 'created',
    icon: FILTER_ICONS.created,
    label: 'backlink.createdDateOption',
    example: 'filters.example.dateAfter',
  },
  {
    kind: 'type',
    icon: FILTER_ICONS.blockType,
    label: 'backlink.typeOption',
    example: 'pageBrowser.filter.blockType.page',
  },
  {
    kind: 'tagPrefix',
    icon: FILTER_ICONS.tagPrefix,
    label: 'backlink.tagPrefixOption',
    example: 'filters.example.tagPrefix',
  },
]

/** The menu's rows; Source page only where the caller names the pages. */
function backlinkFilterItems(
  t: TFunction,
  sourcePages: readonly SourcePageOption[] | undefined,
  onAdd: (filter: BacklinkFilter) => void,
): AddFilterItem[] {
  return ROWS.filter(({ kind }) => kind !== 'sourcePage' || sourcePages !== undefined).map(
    ({ kind, icon, label, example }) => ({
      key: kind,
      icon,
      label: t(label),
      example: t(example),
      form: (close) => (
        <Suspense fallback={<Spinner className="mx-auto text-muted-foreground" />}>
          <BacklinkFilterForm
            kind={kind}
            sourcePages={sourcePages ?? []}
            onAdd={(filter) => {
              onAdd(filter)
              close()
            }}
          />
        </Suspense>
      ),
    }),
  )
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface BacklinkFilterBuilderProps {
  filters: BacklinkFilter[]
  sort: BacklinkSort | null
  onFiltersChange: (filters: BacklinkFilter[]) => void
  onSortChange: (sort: BacklinkSort | null) => void
  totalCount: number
  filteredCount: number
  /** Passed to `FilterSortControls` as `loadProperties`. */
  loadSortProperties?: boolean
  tagResolver?: (id: string) => string
  /** The pages the loaded references come from; given, Add filter offers a Source page filter. */
  sourcePages?: SourcePageOption[]
  /** Names a Source page pill's page. */
  pageResolver?: (id: string) => string
}

// ---------------------------------------------------------------------------
// React-key stamping for filter pills
//
// Each filter added via `handleAddFilter` is stamped with a monotonic
// `_addId`. `FilterPillRow` uses `_addId` as the React `key`, which gives
// every pill a collision-free identity even for byte-identical filters
// that bypass the data-level dedup guard (e.g. a future regression that
// removed the dedup, or an external caller that injects duplicates).
//
// `_addId` is a frontend-only marker — never declared on the Rust
// `BacklinkFilter` enum and never deserialised on the backend (Rust serde
// tolerates extra fields, so the IPC layer ignores it). The fallback
// `WeakMap` lazily assigns ids to filters that arrive from props without
// one (e.g. test fixtures that bypass `handleAddFilter`); the WeakMap
// keying preserves id stability across renders.
// ---------------------------------------------------------------------------

let nextFilterAddId = 0
const filterAddIdFallback = new WeakMap<object, number>()

function ensureAddId(filter: BacklinkFilter): FilterWithKey {
  const candidate = filter as Partial<FilterWithKey>
  if (typeof candidate._addId === 'number') return filter as FilterWithKey
  let id = filterAddIdFallback.get(filter)
  if (id === undefined) {
    id = ++nextFilterAddId
    filterAddIdFallback.set(filter, id)
  }
  return { ...filter, _addId: id }
}

// ---------------------------------------------------------------------------
// Structural filter key (for duplicate detection)
// ---------------------------------------------------------------------------

function getFilterKey(filter: BacklinkFilter): string {
  switch (filter.type) {
    case 'BlockType': {
      return `BlockType:${filter.block_type}`
    }
    case 'TodoState': {
      return `TodoState:${filter.state}`
    }
    case 'Priority': {
      return `Priority:${filter.level}`
    }
    case 'Not': {
      // The stamped `_addId` rides on the outer filter only.
      return `Not:${JSON.stringify(filter.filter)}`
    }
    case 'PropertyText': {
      return `PropertyText:${filter.key}:${filter.op}:${filter.value}`
    }
    case 'PropertyNum': {
      return `PropertyNum:${filter.key}:${filter.op}:${filter.value}`
    }
    case 'PropertyDate': {
      return `PropertyDate:${filter.key}:${filter.op}:${filter.value}`
    }
    case 'PropertyIsSet': {
      return `PropertyIsSet:${filter.key}`
    }
    case 'PropertyIsEmpty': {
      return `PropertyIsEmpty:${filter.key}`
    }
    case 'Contains': {
      return `Contains:${filter.query}`
    }
    case 'CreatedInRange': {
      return `CreatedInRange:${filter.after ?? ''}:${filter.before ?? ''}`
    }
    case 'HasTag': {
      return `HasTag:${filter.tag_id}`
    }
    case 'HasTagPrefix': {
      return `HasTagPrefix:${filter.prefix}`
    }
    case 'SourcePage': {
      return `SourcePage:${filter.included.join(',')}:${filter.excluded.join(',')}`
    }
    case 'And':
    case 'DueDate':
    case 'Or': {
      return JSON.stringify(filter)
    }
  }
}

/** The one page a Source page pill names; `undefined` for every other filter. */
function sourcePageOf(filter: BacklinkFilter): string | undefined {
  return filter.type === 'SourcePage' ? (filter.included[0] ?? filter.excluded[0]) : undefined
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function BacklinkFilterBuilder({
  filters,
  sort,
  onFiltersChange,
  onSortChange,
  totalCount,
  filteredCount,
  loadSortProperties = true,
  tagResolver,
  sourcePages,
  pageResolver,
}: BacklinkFilterBuilderProps): React.ReactElement {
  const { t } = useTranslation()
  const addFilterButtonRef = useRef<HTMLButtonElement>(null)

  const handleAddFilter = useCallback(
    (filter: BacklinkFilter) => {
      const key = getFilterKey(filter)
      const isDuplicate = filters.some((f) => getFilterKey(f) === key)
      if (isDuplicate) {
        notify.error(t('backlink.filterAlreadyApplied'))
        return
      }
      // Stamp a per-add monotonic React key so the pill row's
      // `key={filter._addId}` is collision-free even past the data-level
      // dedup above. `_addId` rides along on the filter object; the Rust
      // serde layer silently drops the extra field on the IPC boundary.
      const stamped: FilterWithKey = { ...filter, _addId: ++nextFilterAddId }
      // A page is either included or excluded: the opposite pill for it flips in place.
      const page = sourcePageOf(filter)
      const flipped = page === undefined ? -1 : filters.findIndex((f) => sourcePageOf(f) === page)
      onFiltersChange(flipped === -1 ? [...filters, stamped] : filters.with(flipped, stamped))
    },
    [filters, onFiltersChange, t],
  )

  const handleRemoveFilter = useCallback(
    (index: number) => {
      const next = filters.filter((_, i) => i !== index)
      onFiltersChange(next)
      requestAnimationFrame(() => addFilterButtonRef.current?.focus())
    },
    [filters, onFiltersChange],
  )

  const handleClearAll = useCallback(() => {
    onFiltersChange([])
    onSortChange(null)
    requestAnimationFrame(() => addFilterButtonRef.current?.focus())
  }, [onFiltersChange, onSortChange])

  const hasFilters = filters.length > 0 || sort !== null

  return (
    <fieldset
      className="backlink-filter-builder space-y-2 border-0 p-0 m-0"
      aria-label={t('backlink.filtersLabel')}
    >
      <legend className="sr-only">{t('backlink.filtersLegend')}</legend>

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {t('backlink.filtersApplied', { count: filters.length })}
      </div>

      <FilterBar
        hasChips={filters.length > 0}
        chips={
          <FilterPillRow
            filters={filters.map(ensureAddId)}
            onRemove={handleRemoveFilter}
            tagResolver={tagResolver}
            pageResolver={pageResolver}
          />
        }
        addFilter={
          <AddFilterMenu
            items={backlinkFilterItems(t, sourcePages, handleAddFilter)}
            triggerRef={addFilterButtonRef}
          />
        }
        onClearAll={handleClearAll}
        trailing={
          <FilterSortControls
            sort={sort}
            onSortChange={onSortChange}
            loadProperties={loadSortProperties}
          />
        }
      />

      {/* Count display */}
      {hasFilters && (
        <p
          className="filter-count text-xs text-muted-foreground"
          aria-live="polite"
          aria-atomic="true"
        >
          {t('backlink.showingCount', { filtered: filteredCount, total: totalCount })}
        </p>
      )}
    </fieldset>
  )
}
