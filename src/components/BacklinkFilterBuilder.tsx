/**
 * BacklinkFilterBuilder -- pill-based filter builder for backlink queries.
 *
 * Controlled component: parent owns `filters` and `sort` state.
 * Renders active filters as removable pills and provides an `t('backlink.addFilterLabel')` flow.
 *
 * Filter pills are rendered by `FilterPillRow`; sort controls by
 * `FilterSortControls`. Both were extracted for testability (#651-R4).
 */

import { Filter, X } from 'lucide-react'
import type React from 'react'
import { lazy, Suspense, useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { SourcePageOption } from '@/components/backlink-filter/categories/SourcePageFilterForm'
import { FilterBar } from '@/components/filters/FilterBar'
import { FilterPillRow, type FilterWithKey } from '@/components/filters/FilterPillRow'
import { FilterSortControls } from '@/components/filters/FilterSortControls'
import { Button } from '@/components/ui/button'
import type { BacklinkFilter, BacklinkSort } from '@/lib/bindings'
import { notify } from '@/lib/notify'

// #5441 — lazy: the add-filter row (its category forms and cmdk) only renders after
// "Add filter" is clicked, so it loads then instead of with every references panel.
const AddFilterRow = lazy(() =>
  import('@/components/backlink-filter/AddFilterRow').then((m) => ({ default: m.AddFilterRow })),
)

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
  propertyKeys: string[]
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
// Structural filter key (for duplicate detection — #329)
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
  propertyKeys,
  loadSortProperties = true,
  tagResolver,
  sourcePages,
  pageResolver,
}: BacklinkFilterBuilderProps): React.ReactElement {
  const { t } = useTranslation()
  const [showAddRow, setShowAddRow] = useState(false)
  const addFilterButtonRef = useRef<HTMLButtonElement>(null)

  const handleAddFilter = useCallback(
    (filter: BacklinkFilter) => {
      const key = getFilterKey(filter)
      const isDuplicate = filters.some((f) => getFilterKey(f) === key)
      if (isDuplicate) {
        notify.error(t('backlink.filterAlreadyApplied'))
        setShowAddRow(false)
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
      setShowAddRow(false)
      requestAnimationFrame(() => addFilterButtonRef.current?.focus())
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
          <Button
            ref={addFilterButtonRef}
            variant="outline"
            size="xs"
            className="add-filter-button"
            onClick={() => setShowAddRow(true)}
            aria-label={t('backlink.addFilterLabel')}
          >
            <Filter className="h-3 w-3" />
            {t('backlink.addFilterLabel')}
          </Button>
        }
        clearAll={
          <Button
            variant="ghost"
            size="xs"
            className="clear-all-button"
            onClick={handleClearAll}
            aria-label={t('backlink.clearAllLabel')}
          >
            <X className="h-3 w-3" />
            {t('backlink.clearAllButton')}
          </Button>
        }
        trailing={
          <FilterSortControls
            sort={sort}
            onSortChange={onSortChange}
            loadProperties={loadSortProperties}
          />
        }
      />

      {/* Add filter row */}
      {showAddRow && (
        <Suspense fallback={null}>
          <AddFilterRow
            propertyKeys={propertyKeys}
            sourcePages={sourcePages}
            onApply={handleAddFilter}
            onCancel={() => {
              setShowAddRow(false)
              requestAnimationFrame(() => addFilterButtonRef.current?.focus())
            }}
          />
        </Suspense>
      )}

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
