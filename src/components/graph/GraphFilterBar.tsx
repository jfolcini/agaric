/**
 * GraphFilterBar — multi-dimension filter UI for the graph view.
 *
 * Shows each active filter as a removable pill, plus a `t('graph.filter.addFilter')` button
 * that opens a popover for picking a dimension and value. Built on top of
 * `FilterPill`, Radix `Popover`, and `Select` primitives — no custom
 * overlays or classes.
 *
 * On a phone it is a `FiltersSheet` and the added filters' `line` under it.
 *
 * Controlled component: parent owns the `filters` array and receives change
 * notifications via `onFiltersChange`. Duplicate filters of the same type are
 * replaced rather than stacked.
 */

import type { TFunction } from 'i18next'
import { Filter } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { FilterBar } from '@/components/filters/FilterBar'
import { FiltersSheet } from '@/components/filters/FiltersSheet'
import { Button } from '@/components/ui/button'
import { FilterPill } from '@/components/ui/filter-pill'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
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

/** Tag shape accepted by the tag-dimension selector. Compatible with `TagCacheRow`. */
export interface GraphFilterBarTag {
  tag_id: string
  name: string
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
  /** Tag catalogue used to populate the tag dimension. */
  allTags: GraphFilterBarTag[]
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
function filterLabel(filter: GraphFilter, t: TFunction): string {
  switch (filter.type) {
    case 'tag': {
      // Robustness: an empty set is a match-everything no-op (the Add-filter
      // form prevents constructing one); never render 'Tag: 0'.
      return filter.tagIds.length === 0
        ? t('graph.filter.tag')
        : `${t('graph.filter.tag')}: ${filter.tagIds.length}`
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
// Add-filter popover contents
// ---------------------------------------------------------------------------

interface AddFilterFormProps {
  allTags: GraphFilterBarTag[]
  existingFilters: GraphFilter[]
  onApply: (filter: GraphFilter) => void
  onCancel: () => void
}

function AddFilterForm({
  allTags,
  existingFilters,
  onApply,
  onCancel,
}: AddFilterFormProps): React.ReactElement {
  const { t } = useTranslation()

  const [dimension, setDimension] = useState<GraphFilterType | ''>('')

  // Per-dimension state — kept separate so switching dimensions doesn't clobber
  // half-typed values.
  const [tagIds, setTagIds] = useState<string[]>([])
  const [statusValues, setStatusValues] = useState<string[]>([])
  const [priorityValues, setPriorityValues] = useState<string[]>([])
  const [boolValue, setBoolValue] = useState<'true' | 'false'>('true')

  // A filter is only applicable once its chosen dimension has a concrete
  // value. Multi-value dimensions (tag/status/priority) need at least one
  // selection — an empty array would build a match-everything no-op filter
  // with a broken pill label ('Tag: 0' / 'Status: '). Boolean dimensions and
  // `excludeTemplates` always carry a valid value, so they're applicable as
  // soon as the dimension is picked.
  const canApply = useMemo(() => {
    switch (dimension) {
      case '': {
        return false
      }
      case 'tag': {
        return tagIds.length > 0
      }
      case 'status': {
        return statusValues.length > 0
      }
      case 'priority': {
        return priorityValues.length > 0
      }
      case 'excludeJournal':
      case 'excludeTemplates':
      case 'hasBacklinks':
      case 'hasDueDate':
      case 'hasScheduledDate': {
        return true
      }
    }
  }, [dimension, tagIds, statusValues, priorityValues])

  const handleSubmit = useCallback(
    (e: React.SubmitEvent<HTMLFormElement>) => {
      e.preventDefault()
      if (!canApply) return
      if (!dimension) return
      let filter: GraphFilter
      switch (dimension) {
        case 'tag': {
          filter = { type: 'tag', tagIds }
          break
        }
        case 'status': {
          filter = { type: 'status', values: statusValues }
          break
        }
        case 'priority': {
          filter = { type: 'priority', values: priorityValues }
          break
        }
        case 'hasDueDate': {
          filter = { type: 'hasDueDate', value: boolValue === 'true' }
          break
        }
        case 'hasScheduledDate': {
          filter = { type: 'hasScheduledDate', value: boolValue === 'true' }
          break
        }
        case 'hasBacklinks': {
          filter = { type: 'hasBacklinks', value: boolValue === 'true' }
          break
        }
        case 'excludeTemplates': {
          filter = { type: 'excludeTemplates', value: true }
          break
        }
        case 'excludeJournal': {
          filter = { type: 'excludeJournal', value: true }
          break
        }
      }
      onApply(filter)
    },
    [canApply, dimension, tagIds, statusValues, priorityValues, boolValue, onApply],
  )

  const toggleMultiValue = useCallback(
    (current: string[], value: string): string[] =>
      current.includes(value) ? current.filter((v) => v !== value) : [...current, value],
    [],
  )

  // Dimensions already in use should be hidden from the "add" selector so the
  // user can't stack duplicates (replacement would be confusing).
  const usedTypes = useMemo(() => new Set(existingFilters.map((f) => f.type)), [existingFilters])

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- form-level onKeyDown intercepts Escape to cancel; belongs on the form container, not a child control
    <form
      className="flex flex-col gap-2"
      aria-label={t('graph.filter.addFilter')}
      onSubmit={handleSubmit}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel()
      }}
    >
      <Select
        value={dimension || '__none__'}
        onValueChange={(val) => setDimension(val === '__none__' ? '' : (val as GraphFilterType))}
      >
        <SelectTrigger size="sm" aria-label={t('graph.filter.selectDimension')}>
          <SelectValue placeholder={t('graph.filter.selectDimension')} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__none__">{t('graph.filter.selectDimension')}</SelectItem>
          {!usedTypes.has('tag') && <SelectItem value="tag">{t('graph.filter.tag')}</SelectItem>}
          {!usedTypes.has('status') && (
            <SelectItem value="status">{t('graph.filter.status')}</SelectItem>
          )}
          {!usedTypes.has('priority') && (
            <SelectItem value="priority">{t('graph.filter.priority')}</SelectItem>
          )}
          {!usedTypes.has('hasDueDate') && (
            <SelectItem value="hasDueDate">{t('graph.filter.hasDueDate')}</SelectItem>
          )}
          {!usedTypes.has('hasScheduledDate') && (
            <SelectItem value="hasScheduledDate">{t('graph.filter.hasScheduledDate')}</SelectItem>
          )}
          {!usedTypes.has('hasBacklinks') && (
            <SelectItem value="hasBacklinks">{t('graph.filter.hasBacklinks')}</SelectItem>
          )}
          {!usedTypes.has('excludeTemplates') && (
            <SelectItem value="excludeTemplates">{t('graph.filter.excludeTemplates')}</SelectItem>
          )}
          {!usedTypes.has('excludeJournal') && (
            <SelectItem value="excludeJournal">{t('graph.filter.excludeJournal')}</SelectItem>
          )}
        </SelectContent>
      </Select>

      {dimension === 'tag' && (
        <fieldset className="flex flex-col gap-1 border-0 p-0 m-0">
          <legend className="sr-only">{t('graph.filter.tagPlural')}</legend>
          {allTags.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t('graph.filter.tagNoTags')}</p>
          ) : (
            // Replace bare `overflow-y-auto` with the shared ScrollArea
            // primitive (AGENTS.md mandates ScrollArea for every scrollable
            // container).
            <ScrollArea className="max-h-40">
              <div className="flex flex-col gap-1">
                {allTags.map((tag) => (
                  <label
                    key={tag.tag_id}
                    className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-xs hover:bg-muted"
                  >
                    {/*
                     * The visible <span> is the single source of truth
                     * for the checkbox's accessible name. We wire it up with
                     * `aria-labelledby` (not `aria-label`) so the name stays in
                     * one place — see the matching test in GraphFilterBar.test.
                     */}
                    <input
                      type="checkbox"
                      aria-labelledby={`graph-tag-${tag.tag_id}`}
                      checked={tagIds.includes(tag.tag_id)}
                      onChange={() => setTagIds((c) => toggleMultiValue(c, tag.tag_id))}
                    />
                    <span id={`graph-tag-${tag.tag_id}`}>{tag.name}</span>
                  </label>
                ))}
              </div>
            </ScrollArea>
          )}
        </fieldset>
      )}

      {dimension === 'status' && (
        <fieldset className="flex flex-col gap-1 border-0 p-0 m-0">
          <legend className="sr-only">{t('graph.filter.status')}</legend>
          <div className="flex flex-col gap-1">
            {GRAPH_STATUS_VALUES.map((v) => (
              <label
                key={v}
                className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-xs hover:bg-muted"
              >
                <input
                  type="checkbox"
                  checked={statusValues.includes(v)}
                  onChange={() => setStatusValues((c) => toggleMultiValue(c, v))}
                  aria-label={t(`graph.filter.statusValue.${v}`)}
                />
                <span>{t(`graph.filter.statusValue.${v}`)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {dimension === 'priority' && (
        <fieldset className="flex flex-col gap-1 border-0 p-0 m-0">
          <legend className="sr-only">{t('graph.filter.priority')}</legend>
          <div className="flex flex-col gap-1">
            {PRIORITY_LEVELS.map((v) => (
              <label
                key={v}
                className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-xs hover:bg-muted"
              >
                <input
                  type="checkbox"
                  checked={priorityValues.includes(v)}
                  onChange={() => setPriorityValues((c) => toggleMultiValue(c, v))}
                  aria-label={t(`graph.filter.priorityValue.${v}`)}
                />
                <span>{t(`graph.filter.priorityValue.${v}`)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {(dimension === 'hasDueDate' ||
        dimension === 'hasScheduledDate' ||
        dimension === 'hasBacklinks') && (
        <Select value={boolValue} onValueChange={(val) => setBoolValue(val as 'true' | 'false')}>
          <SelectTrigger
            size="sm"
            aria-label={t(`graph.filter.${dimension}` as `graph.filter.${GraphFilterType}`)}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="true">{t('graph.filter.yes')}</SelectItem>
            <SelectItem value="false">{t('graph.filter.no')}</SelectItem>
          </SelectContent>
        </Select>
      )}

      {dimension === 'excludeTemplates' && (
        <p className="text-xs text-muted-foreground">{t('graph.filter.excludeTemplates')}</p>
      )}

      {dimension === 'excludeJournal' && (
        <p className="text-xs text-muted-foreground">{t('graph.filter.excludeJournal')}</p>
      )}

      <div className="flex items-center justify-end gap-1.5">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onCancel}
          aria-label={t('graph.filter.cancel')}
        >
          {t('graph.filter.cancel')}
        </Button>
        <Button
          type="submit"
          variant="default"
          size="xs"
          disabled={!canApply}
          aria-label={t('graph.filter.apply')}
        >
          {t('graph.filter.apply')}
        </Button>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function GraphFilterBar({
  filters,
  onFiltersChange,
  allTags,
  totalCount,
  filteredCount,
  edgesShown,
  edgesTotal,
  edgesTruncated,
}: GraphFilterBarProps): React.ReactElement {
  const { t } = useTranslation()
  const [popoverOpen, setPopoverOpen] = useState(false)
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
      // Replace existing filter of the same type (prevents duplicate pills).
      const key = getGraphFilterKey(filter)
      const withoutSameType = filters.filter((f) => f.type !== filter.type)
      const isExact = filters.some((f) => getGraphFilterKey(f) === key)
      if (isExact) {
        setPopoverOpen(false)
        return
      }
      onFiltersChange([...withoutSameType, filter])
      setPopoverOpen(false)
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
  // On a phone the journal filter is a switch, so the chips are the filters the user added.
  const shown = onPhone ? filters.filter((f) => f.type !== 'excludeJournal') : filters
  const chips = shown.map((filter) => {
    const label = filterLabel(filter, t)
    return (
      <FilterPill
        key={`${filter.type}-${getGraphFilterKey(filter)}`}
        label={label}
        removeAriaLabel={t('graph.filter.removeFilter', { label })}
        onRemove={() => handleRemove(filter)}
      />
    )
  })
  const addFilter = (
    <Popover
      open={popoverOpen}
      onOpenChange={setPopoverOpen}
      sheetTitle={t('graph.filter.addFilterPopoverLabel')}
    >
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="xs"
          aria-label={t('graph.filter.addFilter')}
          aria-expanded={popoverOpen}
        >
          <Filter className="h-3 w-3" aria-hidden="true" />
          {t('graph.filter.addFilter')}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-72 max-w-[calc(100vw-2rem)]"
        align="start"
        aria-label={t('graph.filter.addFilterPopoverLabel')}
      >
        <AddFilterForm
          allTags={allTags}
          existingFilters={filters}
          onApply={handleAdd}
          onCancel={() => setPopoverOpen(false)}
        />
      </PopoverContent>
    </Popover>
  )
  const bar = (
    <fieldset
      className="graph-filter-bar m-0 min-w-0 border-0 p-0"
      aria-label={t('graph.filter.addFilter')}
      data-testid="graph-filter-bar"
    >
      <legend className="sr-only">{t('graph.filter.addFilter')}</legend>
      <FilterBar
        hasChips={shown.length > 0}
        chips={chips}
        addFilter={addFilter}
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
          <FiltersSheet count={filters.length}>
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
