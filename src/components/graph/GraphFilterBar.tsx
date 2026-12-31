/**
 * GraphFilterBar — multi-dimension filter UI for the graph view.
 *
 * Shows each active filter as a removable pill, plus the *Add filter* menu
 * (`AddFilterMenu`) with the graph's own filters.
 *
 * On a phone it is a `FiltersSheet` and the added filters' `line` under it.
 *
 * Controlled component: parent owns the `filters` array and receives change
 * notifications via `onFiltersChange`. A filter of each type at a time: the
 * menu leaves out the types in use.
 */

import type { TFunction } from 'i18next'
import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { type AddFilterItem, AddFilterMenu } from '@/components/filters/AddFilterMenu'
import { FILTER_ICONS } from '@/components/filters/filter-icons'
import { FilterBar } from '@/components/filters/FilterBar'
import { FiltersSheet } from '@/components/filters/FiltersSheet'
import { ChoiceRows, FilterForm, ValuesForm } from '@/components/filters/forms/FilterForm'
import { TagSearchList } from '@/components/filters/forms/TagSearchList'
import { FilterPill } from '@/components/ui/filter-pill'
import { ToggleRow } from '@/components/ui/toggle-row'
import { useIsTouch } from '@/hooks/useIsTouch'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { canonicalToGraphFilters, graphFiltersToCanonical } from '@/lib/filters/model'
import { parseFilterPredicates } from '@/lib/filters/validate'
import {
  GRAPH_STATUS_VALUES,
  type GraphFilter,
  type GraphFilterType,
  getGraphFilterKey,
} from '@/lib/graph-filters'
import { logger } from '@/lib/logger'
import { PRIORITY_LEVELS } from '@/lib/priority-levels'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

/**
 * LocalStorage key for persisting the user's graph filters across
 * navigation. Stored as a JSON-serialised `GraphFilter[]`. Reads + writes are
 * wrapped in `try/catch` to survive corrupted or unavailable storage (private
 * browsing, quota exceeded, SSR), and guarded by `typeof window !==
 * 'undefined'` so this component can render in non-browser test runners.
 */
const STORAGE_KEY = 'agaric:graph-filters'

/**
 * One list per space: a tag filter holds tag ids, which match nothing
 * in another space. Before a space is active there is no graph to filter.
 */
function graphFiltersStorageKey(spaceId: string | null): string {
  return spaceId == null ? STORAGE_KEY : `${STORAGE_KEY}:${spaceId}`
}

/**
 * Narrow an `unknown` value to the legacy `GraphFilter` shape, validating
 * every field the `type` discriminant claims rather than trusting the parsed
 * JSON in `readPersistedFilters` below. An
 * unrecognised `type` is rejected outright, matching `isFilterPredicate`'s
 * discipline for the canonical branch below it
 * (`src/lib/filters/validate.ts`).
 */
function isLegacyGraphFilter(value: unknown): value is GraphFilter {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  switch (v['type']) {
    case 'tag': {
      return Array.isArray(v['tagIds']) && v['tagIds'].every((t) => typeof t === 'string')
    }
    case 'status':
    case 'priority': {
      return Array.isArray(v['values']) && v['values'].every((t) => typeof t === 'string')
    }
    case 'hasDueDate':
    case 'hasScheduledDate':
    case 'hasBacklinks':
    case 'excludeTemplates': {
      return typeof v['value'] === 'boolean'
    }
    default: {
      return false
    }
  }
}

/**
 * Read the persisted filter list from localStorage. Returns `null` when no
 * value is stored, when storage is unavailable (SSR), or when the stored value
 * fails to parse — the cases where the parent's default list stands.
 *
 * The graph surface persists its filters as CANONICAL
 * `FilterPredicate[]` (the single cross-surface model) and projects them back
 * to the surface-local `GraphFilter[]` on read via
 * `canonicalToGraphFilters`. The canonical model is therefore the source of
 * truth at the persistence boundary; `GraphView` / `applyGraphFilters` and the
 * `GraphFilter[]` prop contract are unchanged.
 *
 * A legacy stored value (a bare `GraphFilter[]`, lacking a `kind`
 * discriminant) is still accepted: it is read straight through as
 * `GraphFilter[]`, then re-persisted in canonical form on the next write.
 *
 * The `looksCanonical` sniff below only confirms each entry has a
 * string `kind` — it does not check that the entry's other fields match the
 * shape that `kind` claims. `parsed` is `unknown` fresh out of `JSON.parse`,
 * so a stale entry from an older schema, a hand-edited devtools value, or a
 * future migration can pass the sniff while carrying wrong-typed or
 * borrowed-from-another-variant fields. `parseFilterPredicates` runs the
 * real per-`kind` validator (`src/lib/filters/validate.ts`) over the array
 * and drops any entry that fails — including one with an unrecognised
 * `kind` — before the survivors ever reach `canonicalToGraphFilters`. The
 * mount effect dispatches the cleaned list, even an empty one, so the write
 * effect overwrites the corrupt value.
 */

function readPersistedFilters(key: string): GraphFilter[] | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    // Canonical predicates carry a `kind` discriminant; legacy graph filters
    // carry `type`. Detect and project canonical → graph; pass legacy through.
    const looksCanonical = parsed.every(
      (e): e is Record<string, unknown> =>
        typeof e === 'object' && e !== null && 'kind' in e && typeof e.kind === 'string',
    )
    if (looksCanonical) {
      const { predicates, droppedCount } = parseFilterPredicates(parsed)
      if (droppedCount > 0) {
        logger.warn('GraphFilterBar', 'Dropped invalid persisted filter predicates', {
          key,
          droppedCount,
        })
      }
      return canonicalToGraphFilters(predicates)
    }
    const legacyFilters: GraphFilter[] = []
    let legacyDroppedCount = 0
    for (const entry of parsed) {
      if (isLegacyGraphFilter(entry)) legacyFilters.push(entry)
      else legacyDroppedCount++
    }
    if (legacyDroppedCount > 0) {
      logger.warn('GraphFilterBar', 'Dropped invalid persisted legacy filters', {
        key,
        droppedCount: legacyDroppedCount,
      })
    }
    return legacyFilters
  } catch (err) {
    logger.warn('GraphFilterBar', 'Failed to read persisted filters', { key }, err)
    return null
  }
}

/**
 * Write the current filter list to localStorage as canonical
 * `FilterPredicate[]`. No-ops on SSR / storage errors. See
 * `readPersistedFilters` for the round-trip contract.
 */
function writePersistedFilters(filters: GraphFilter[], key: string): void {
  if (typeof window === 'undefined') return
  try {
    const canonical = graphFiltersToCanonical(filters)
    window.localStorage.setItem(key, JSON.stringify(canonical))
  } catch (err) {
    logger.warn('GraphFilterBar', 'Failed to persist filters', { key }, err)
  }
}

export interface GraphFilterBarProps {
  /** Current filter list. Controlled. */
  filters: GraphFilter[]
  /** Called with the next filter list whenever the user adds/removes/clears. */
  onFiltersChange: (filters: GraphFilter[]) => void
  /** Optional total count of pages — used for the "showing N of M" label. */
  totalCount?: number | undefined
  /** Optional filtered count of pages — used for the "showing N of M" label. */
  filteredCount?: number | undefined
  /**
   * Optional count of link edges actually on screen (post client-side
   * dimension filtering) — the N in the "showing N of M links" truncation
   * notice (count-then-cap).
   */
  edgesShown?: number | undefined
  /**
   * Optional TRUE total of link edges matching the fetch filters, computed
   * independently of the backend edge cap — the M in the notice.
   */
  edgesTotal?: number | undefined
  /** True when the backend edge cap fired and `edgesShown < edgesTotal` (#2298). */
  edgesTruncated?: boolean | undefined
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Human-readable label for a single filter (used inside the pill). */
function filterLabel(filter: GraphFilter, t: TFunction, tagName: (id: string) => string): string {
  switch (filter.type) {
    case 'tag': {
      // Robustness: an empty set is a match-everything no-op (the Add-filter
      // form prevents constructing one); never render 'Tag: 0'.
      const [first, ...rest] = filter.tagIds.map(tagName)
      if (first === undefined) return t('graph.filter.tag')
      const names =
        rest.length > 1
          ? t('graph.filter.tagsMore', { name: first, more: rest.length })
          : [first, ...rest].join(', ')
      return `${t('graph.filter.tag')}: ${names}`
    }
    case 'status': {
      return filter.values.length === 0
        ? t('graph.filter.status')
        : `${t('graph.filter.status')}: ${filter.values.join(', ')}`
    }
    case 'priority': {
      return filter.values.length === 0
        ? t('graph.filter.priority')
        : `${t('graph.filter.priority')}: ${filter.values.join(', ')}`
    }
    case 'hasDueDate': {
      return `${t('graph.filter.hasDueDate')}: ${filter.value ? t('graph.filter.yes') : t('graph.filter.no')}`
    }
    case 'hasScheduledDate': {
      return `${t('graph.filter.hasScheduledDate')}: ${filter.value ? t('graph.filter.yes') : t('graph.filter.no')}`
    }
    case 'hasBacklinks': {
      return `${t('graph.filter.hasBacklinks')}: ${filter.value ? t('graph.filter.yes') : t('graph.filter.no')}`
    }
    case 'excludeTemplates': {
      return t('graph.filter.excludeTemplates')
    }
    case 'excludeJournal': {
      return t('graph.filter.excludeJournal')
    }
  }
}

// ---------------------------------------------------------------------------
// Add filter
// ---------------------------------------------------------------------------

/** Several tags, ticked in the search list. */
function TagsForm({ onAdd }: { onAdd: (tagIds: string[]) => void }): React.ReactElement {
  const [tagIds, setTagIds] = useState<string[]>([])
  return (
    <FilterForm canAdd={tagIds.length > 0} onAdd={() => onAdd(tagIds)}>
      <TagSearchList
        isSelected={(tag) => tagIds.includes(tag.tag_id)}
        onSelect={({ tag_id }) =>
          setTagIds((prev) =>
            prev.includes(tag_id) ? prev.filter((id) => id !== tag_id) : [...prev, tag_id],
          )
        }
      />
    </FilterForm>
  )
}

/** The graph's filters; one of each kind at a time, so those in use are left out. */
function graphFilterItems(
  t: TFunction,
  used: ReadonlySet<GraphFilterType>,
  onAdd: (filter: GraphFilter) => void,
): AddFilterItem[] {
  /** Yes or no, for the filters that ask whether a page has something. */
  const yesNo =
    (type: 'hasDueDate' | 'hasScheduledDate' | 'hasBacklinks') => (close: () => void) => (
      <ChoiceRows
        choices={[
          { value: 'yes', label: t('graph.filter.yes') },
          { value: 'no', label: t('graph.filter.no') },
        ]}
        onPick={(value) => {
          onAdd({ type, value: value === 'yes' })
          close()
        }}
      />
    )
  const items: (AddFilterItem & { key: GraphFilterType })[] = [
    {
      key: 'tag',
      icon: FILTER_ICONS.tag,
      label: t('graph.filter.tag'),
      example: t('filters.example.tag'),
      form: (close) => (
        <TagsForm
          onAdd={(tagIds) => {
            onAdd({ type: 'tag', tagIds })
            close()
          }}
        />
      ),
    },
    {
      key: 'status',
      icon: FILTER_ICONS.state,
      label: t('graph.filter.status'),
      example: t('filterState.todo'),
      form: (close) => (
        <ValuesForm
          legend={t('graph.filter.status')}
          choices={GRAPH_STATUS_VALUES.map((value) => ({
            value,
            label: t(`graph.filter.statusValue.${value}`),
          }))}
          onAdd={(values) => {
            onAdd({ type: 'status', values })
            close()
          }}
        />
      ),
    },
    {
      key: 'priority',
      icon: FILTER_ICONS.priority,
      label: t('graph.filter.priority'),
      example: t('filters.example.priority'),
      form: (close) => (
        <ValuesForm
          legend={t('graph.filter.priority')}
          choices={PRIORITY_LEVELS.map((value) => ({
            value,
            label: t(`graph.filter.priorityValue.${value}`),
          }))}
          onAdd={(values) => {
            onAdd({ type: 'priority', values })
            close()
          }}
        />
      ),
    },
    {
      key: 'hasDueDate',
      icon: FILTER_ICONS.due,
      label: t('graph.filter.hasDueDate'),
      example: t('graph.filter.yes'),
      form: yesNo('hasDueDate'),
    },
    {
      key: 'hasScheduledDate',
      icon: FILTER_ICONS.scheduled,
      label: t('graph.filter.hasScheduledDate'),
      example: t('graph.filter.yes'),
      form: yesNo('hasScheduledDate'),
    },
    {
      key: 'hasBacklinks',
      icon: FILTER_ICONS.hasBacklinks,
      label: t('graph.filter.hasBacklinks'),
      example: t('graph.filter.yes'),
      form: yesNo('hasBacklinks'),
    },
    {
      key: 'excludeTemplates',
      icon: FILTER_ICONS.excludeTemplates,
      label: t('graph.filter.excludeTemplates'),
      onSelect: () => onAdd({ type: 'excludeTemplates', value: true }),
    },
    {
      key: 'excludeJournal',
      icon: FILTER_ICONS.excludeJournal,
      label: t('graph.filter.excludeJournal'),
      example: '2026-01-31',
      onSelect: () => onAdd({ type: 'excludeJournal', value: true }),
    },
  ]
  return items.filter((item) => !used.has(item.key))
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function GraphFilterBar({
  filters,
  onFiltersChange,
  totalCount,
  filteredCount,
  edgesShown,
  edgesTotal,
  edgesTruncated,
}: GraphFilterBarProps): React.ReactElement {
  const { t } = useTranslation()
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()
  const onPhone = isTouch && phoneLayout

  // Hydrate persisted filters once on mount, then write to
  // localStorage whenever the controlled `filters` prop changes. The write
  // effect skips its very first run so it doesn't clobber the just-loaded
  // persisted value with the parent's pre-hydration default state before the
  // hydration dispatch has propagated through the parent.
  const hasHydratedRef = useRef(false)
  // Fixed for this mount: `ViewDispatcher` remounts the graph on a space
  // switch, so one space's list is never written under another's key.
  const [storageKey] = useState(() =>
    graphFiltersStorageKey(useSpaceStore.getState().currentSpaceId),
  )
  useEffect(() => {
    // A stored `[]` (the user removed the default) hydrates as empty.
    const persisted = readPersistedFilters(storageKey)
    if (persisted !== null) {
      onFiltersChange(persisted)
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- mount-only hydration; onFiltersChange is intentionally excluded so the effect does not re-run when the parent recreates the callback
  }, [])

  useEffect(() => {
    if (!hasHydratedRef.current) {
      // Skip the initial commit; the next change to `filters` (whether from
      // hydration above or a user action) will be persisted normally.
      hasHydratedRef.current = true
      return
    }
    writePersistedFilters(filters, storageKey)
  }, [filters, storageKey])

  const handleAdd = useCallback(
    (filter: GraphFilter) => {
      onFiltersChange([...filters, filter])
    },
    [filters, onFiltersChange],
  )

  // By type: the bar holds one filter of each.
  const handleRemove = useCallback(
    (filter: GraphFilter) => {
      onFiltersChange(filters.filter((f) => f.type !== filter.type))
    },
    [filters, onFiltersChange],
  )

  const handleClearAll = useCallback(() => {
    onFiltersChange([])
  }, [onFiltersChange])

  const tagName = useResolveStore((s) => s.resolveTitle)
  // The names arrive after a start that restores the filters.
  useResolveStore((s) => s.version)

  const hasFilters = filters.length > 0
  const showingCount =
    typeof totalCount === 'number' &&
    typeof filteredCount === 'number' &&
    hasFilters &&
    totalCount !== filteredCount
  // The backend edge cap fired: surface a non-blocking "showing
  // N of M links" notice so a partial graph is never rendered silently.
  const showEdgesTruncated =
    edgesTruncated === true && typeof edgesShown === 'number' && typeof edgesTotal === 'number'

  const count = showingCount && (
    <span
      className="text-xs text-muted-foreground"
      aria-live="polite"
      aria-atomic="true"
      data-testid="graph-filter-count"
    >
      {t('graph.filter.showingCount', { filtered: filteredCount, total: totalCount })}
    </span>
  )
  const edgesNotice = showEdgesTruncated && (
    <span
      className="text-xs text-muted-foreground italic"
      aria-live="polite"
      aria-atomic="true"
      data-testid="graph-edges-truncated"
    >
      {t('graph.filter.edgesTruncated', { shown: edgesShown, total: edgesTotal })}{' '}
      {/* #3314 finding 3 — the same edge cap that truncates the edge
          list also makes per-node backlink counts (and the "Has
          backlinks" filter) unreliable; say so in the same notice
          rather than letting the dimension silently misbehave. */}
      {t('graph.filter.backlinksUnavailableTruncated')}
    </span>
  )
  // On a phone the journal filter is a switch, so the chips and the count are the filters the user added.
  const shown = onPhone ? filters.filter((f) => f.type !== 'excludeJournal') : filters
  const chips = shown.map((filter) => {
    const label = filterLabel(filter, t, tagName)
    return (
      <FilterPill
        key={`${filter.type}-${getGraphFilterKey(filter)}`}
        label={label}
        removeAriaLabel={t('graph.filter.removeFilter', { label })}
        onRemove={() => handleRemove(filter)}
      />
    )
  })
  const bar = (
    <fieldset
      className="graph-filter-bar m-0 min-w-0 border-0 p-0"
      aria-label={t('graph.filter.legend')}
      data-testid="graph-filter-bar"
    >
      <legend className="sr-only">{t('graph.filter.legend')}</legend>
      <FilterBar
        hasChips={shown.length > 0}
        chips={chips}
        addFilter={
          <AddFilterMenu
            items={graphFilterItems(t, new Set(filters.map((f) => f.type)), handleAdd)}
          />
        }
        onClearAll={handleClearAll}
        // Only with a notice to show: FilterBar renders the slot whenever it is given.
        trailing={
          count || (edgesNotice && !onPhone) ? (
            <>
              {count}
              {!onPhone && edgesNotice}
            </>
          ) : undefined
        }
      />
    </fieldset>
  )

  return (
    <>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {t('graph.filter.filtersApplied', { count: filters.length })}
      </div>
      {onPhone ? (
        <>
          <FiltersSheet count={shown.length}>
            <ToggleRow
              id="graph-exclude-journal"
              label={t('graph.filter.excludeJournal')}
              checked={filters.some((f) => f.type === 'excludeJournal')}
              onCheckedChange={(on) => {
                const journal: GraphFilter = { type: 'excludeJournal', value: true }
                if (on) handleAdd(journal)
                else handleRemove(journal)
              }}
            />
            {bar}
          </FiltersSheet>
          {/* Under the row, whose last control follows this component. */}
          <FilterBar
            line
            className="order-1 basis-full"
            hasChips={shown.length > 0}
            chips={chips}
            addFilter={null}
          />
          {edgesNotice && <div className="order-1 basis-full">{edgesNotice}</div>}
        </>
      ) : (
        bar
      )}
    </>
  )
}
