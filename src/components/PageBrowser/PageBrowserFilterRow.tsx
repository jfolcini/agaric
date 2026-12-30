/**
 * PageBrowserFilterRow — renders the active compound-filter
 * chips for the Pages view plus the Add-Filter affordance.
 *
 * Each `FilterPrimitive` renders as a removable `FilterPill` (reused verbatim
 * from the backlink/graph filter surfaces). The human-readable label comes
 * from `pageFilterSummary`. Stable React keys come from an `_addId` stamp the
 * orchestrator assigns at creation time (mirrors `FilterPillRow`'s
 * `FilterWithKey` pattern) so structurally-identical chips keep distinct
 * identities across reorders.
 *
 * Server-side filtering is backed by `list_pages_with_metadata`.
 */

import type { TFunction } from 'i18next'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { FilterBar } from '@/components/filters/FilterBar'
import { PROPERTY_OP_CHIP } from '@/components/PageBrowser/add-filter/vocab'
import { AddFilterPopover } from '@/components/PageBrowser/AddFilterPopover'
import { FilterPill } from '@/components/ui/filter-pill'
import { InfoPopover } from '@/components/ui/info-popover'
import type { FilterExpr, DatePredicate, FilterPrimitive } from '@/lib/bindings'
import { dateWordLabel } from '@/lib/column-filter'
import type { PageFilterWithKey } from '@/lib/filters/page-filter-with-key'
import { formatPropertyName } from '@/lib/property-utils'
import { isDateWord } from '@/lib/relative-filter'
import { isExcludeJournalPagesFilter } from '@/stores/pageBrowserFilters'

/** Soft cap above which the Add-Filter affordance warns about query cost. */
export const MAX_PAGE_FILTERS = 8

// Re-exported for existing importers (e.g. `PageBrowserFilterRow.test.tsx`) —
// the type is OWNED by `lib/filters/page-filter-with-key.ts`, since a
// `stores/` consumer must not reach into `components/` for it.
export type { PageFilterWithKey }

export interface PageBrowserFilterRowProps {
  filters: PageFilterWithKey[]
  onAddFilter: (filter: FilterPrimitive) => void
  onRemoveFilter: (index: number) => void
  /**
   * Clears every active chip in one shot. Supplied by the orchestrator
   * (PageBrowser); when present, a "Clear all" control renders on the chip
   * row whenever at least one filter is active. Mirrors `GraphFilterBar`'s
   * clear-all affordance.
   */
  onClearAll?: (() => void) | undefined
  /** A chip's label, with tag and page ids resolved to their names; defaults to the bare `pageFilterSummary`. */
  filterLabel?: ((filter: FilterPrimitive) => string) | undefined
  /**
   * Forwarded to `AddFilterPopover` to hide the Pages-only facet
   * group (Orphan / Stub / No inbound links) so non-Pages surfaces (the
   * Advanced Query view) offer only the shared, engine-supported keys.
   */
  hidePagesFacets?: boolean | undefined
  /**
   * Forwarded to `AddFilterPopover` to offer the advanced-only facet
   * group (State / Block type / Due date / Scheduled / Created). The Advanced
   * Query view passes this; the Pages browser does not, so those facets stay
   * off the Pages surface.
   */
  showAdvancedFacets?: boolean | undefined
  /** `FilterBar`'s `line`. */
  line?: boolean | undefined
}

/**
 * Human-readable one-line summary for a Pages filter chip. Mirrors
 * `filterSummary` in `FilterPillRow.tsx` but over the `FilterPrimitive`
 * vocabulary. `t` is passed so the labels are i18n-keyed.
 */
/** Extracted so `pageFilterSummary`'s switch stays under the cognitive-complexity cap. */
function lastEditedSummary(
  spec: Extract<FilterPrimitive, { type: 'LastEdited' }>['spec'],
  t: TFunction,
): string {
  if (spec.type === 'OlderThan') {
    // The Pages UI only emits `OlderThan{30}`, for which the canonical bucket
    // label reads best. A deep-linked / saved-view filter could carry any
    // `days`, so fall back to the value-aware rolling label rather than always
    // showing the fixed bucket text (which would mislabel non-30 values).
    return spec.days === 30
      ? t('pageBrowser.filter.lastEdited.older')
      : t('pageBrowser.filter.summaryLastEditedRolling', { days: spec.days })
  }
  if (spec.type === 'Range')
    return t('pageBrowser.filter.summaryLastEditedRange', { start: spec.start, end: spec.end })
  const buckets: Record<number, string> = {
    1: 'pageBrowser.filter.lastEdited.today',
    7: 'pageBrowser.filter.lastEdited.thisWeek',
    30: 'pageBrowser.filter.lastEdited.thisMonth',
  }
  const key = buckets[spec.days]
  return key ? t(key) : t('pageBrowser.filter.summaryLastEditedRolling', { days: spec.days })
}

/** Extracted so `pageFilterSummary`'s switch stays under the cognitive-complexity cap. */
function hasPropertySummary(
  filter: Extract<FilterPrimitive, { type: 'HasProperty' }>,
  t: TFunction,
  /**
   * The same page/block-id resolver `pageFilterSummary` already
   * threads to the relational chips. A `Ref`-valued property operand is a ULID,
   * so without this the user picks "Roadmap" in `PageRefInput` and the
   * chip reads `owner = 01ARZ…`.
   */
  refResolver?: (id: string) => string,
): string {
  const { predicate } = filter
  const key = formatPropertyName(filter.key, t)
  // The two nullary operators render as their own whole sentence, not as
  // `{key} {op} {value}`. Narrowing them off first leaves `predicate.type`
  // exactly `ValueBearingOpKind`, which is what makes the PROPERTY_OP_CHIP
  // lookup below total at COMPILE time.
  if (predicate.type === 'Exists') return t('pageBrowser.filter.summaryHasProperty', { key })
  if (predicate.type === 'NotExists') return t('pageBrowser.filter.summaryNotHasProperty', { key })

  if (predicate.type === 'Between') {
    return t('pageBrowser.filter.summaryProperty', {
      key,
      op: '=',
      value: `${predicate.from.value}..${predicate.to.value}`,
    })
  }
  // The glyph comes from the total `PROPERTY_OP_CHIP` table, which cannot
  // silently absorb a ninth operator (see its doc comment).
  const chip = PROPERTY_OP_CHIP[predicate.type]
  const op = 'glyph' in chip ? chip.glyph : t(chip.labelKey)
  // The operand is `predicate.value.value` for every `PropertyValue` variant
  // (no per-variant ternary needed); only `Ref` needs resolving.
  const value =
    predicate.value.type === 'Ref' && refResolver
      ? refResolver(predicate.value.value)
      : predicate.value.value
  return t('pageBrowser.filter.summaryProperty', { key, op, value })
}

/**
 * Human-readable summary for a `DueDate` / `Scheduled` chip. `prefix`
 * is the localised facet word ("due" / "scheduled"); the operator + date(s) are
 * appended. Extracted so `pageFilterSummary`'s switch stays under the
 * cognitive-complexity cap.
 */
function datePredicateSummary(prefix: string, predicate: DatePredicate, t: TFunction): string {
  if (predicate.type === 'On' && isDateWord(predicate.date)) {
    const word = t(dateWordLabel(predicate.date))
    return t('pageBrowser.filter.summaryDateWord', { prefix, word })
  }
  switch (predicate.type) {
    case 'IsNull': {
      return t('pageBrowser.filter.summaryDateIsNull', { prefix })
    }
    case 'Before': {
      return t('pageBrowser.filter.summaryDateBefore', { prefix, date: predicate.date })
    }
    case 'After': {
      return t('pageBrowser.filter.summaryDateAfter', { prefix, date: predicate.date })
    }
    case 'OnOrBefore': {
      return t('pageBrowser.filter.summaryDateOnOrBefore', { prefix, date: predicate.date })
    }
    case 'OnOrAfter': {
      return t('pageBrowser.filter.summaryDateOnOrAfter', { prefix, date: predicate.date })
    }
    case 'On': {
      return t('pageBrowser.filter.summaryDateOn', { prefix, date: predicate.date })
    }
    case 'Between':
    // A saved view's or `v2:` query's predicate is unvalidated JSON.
    default: {
      return t('pageBrowser.filter.summaryDateBetween', {
        prefix,
        from: predicate.from,
        to: predicate.to,
      })
    }
  }
}

/**
 * "state: TODO, DOING" / "state not: …" / appends "none" when the
 * is-null toggle is set. Extracted so `pageFilterSummary` stays under the cap.
 */
function stateSummary(filter: Extract<FilterPrimitive, { type: 'State' }>, t: TFunction): string {
  const list = filter.values.join(', ')
  const parts = [list, filter.is_null ? t('pageBrowser.filter.summaryStateNone') : '']
    .filter((p) => p !== '')
    .join(', ')
  return filter.exclude
    ? t('pageBrowser.filter.summaryStateExclude', { values: parts })
    : t('pageBrowser.filter.summaryState', { values: parts })
}

/** "priority 1, none" / "priority not: 1". */
function prioritySummary(
  filter: Extract<FilterPrimitive, { type: 'Priority' }>,
  t: TFunction,
): string {
  const values = [
    ...filter.values,
    ...(filter.is_null ? [t('pageBrowser.filter.summaryPriorityNone')] : []),
  ].join(', ')
  return filter.exclude
    ? t('pageBrowser.filter.summaryPriorityExclude', { values })
    : t('pageBrowser.filter.summaryPriority', { priority: values })
}

/** #1280 D2 — "type: content, page" / negated "type not: …". */
function blockTypeSummary(
  filter: Extract<FilterPrimitive, { type: 'BlockType' }>,
  t: TFunction,
): string {
  const list = filter.values.join(', ')
  return filter.exclude
    ? t('pageBrowser.filter.summaryBlockTypeExclude', { values: list })
    : t('pageBrowser.filter.summaryBlockType', { values: list })
}

function resolved(resolver: ((id: string) => string) | undefined, id: string): string {
  return resolver ? resolver(id) : id
}

function pathGlobSummary(
  filter: Extract<FilterPrimitive, { type: 'PathGlob' }>,
  t: TFunction,
): string {
  if (isExcludeJournalPagesFilter(filter)) return t('pageBrowser.filter.facetExcludeJournalPages')
  // The path-exclude toggle ships, so the Pages popover emits both the
  // `exclude: false` ("path") and `exclude: true` ("not path") variants.
  return filter.exclude
    ? t('pageBrowser.filter.summaryPathExclude', { pattern: filter.pattern })
    : t('pageBrowser.filter.summaryPath', { pattern: filter.pattern })
}

/** #1280 D2 — "created after X", "created before Y", or "created X…Y". */
function createdSummary(
  filter: Extract<FilterPrimitive, { type: 'Created' }>,
  t: TFunction,
): string {
  if (filter.after && filter.before)
    return t('pageBrowser.filter.summaryCreatedBetween', {
      after: filter.after,
      before: filter.before,
    })
  if (filter.after) return t('pageBrowser.filter.summaryCreatedAfter', { date: filter.after })
  if (filter.before) return t('pageBrowser.filter.summaryCreatedBefore', { date: filter.before })
  return t('pageBrowser.filter.summaryUnknown')
}

/**
 * Per-facet long-form description for the boolean Pages facets, opened from an
 * ⓘ beside the chip so the (necessarily terse) chip label can be explained on a
 * tap. Mirrors the descriptions shown in the Add-Filter popover. Returns
 * `undefined` for value-bearing facets whose chip label already self-describes.
 */
export function pageFilterChipInfo(filter: FilterPrimitive, t: TFunction): string | undefined {
  if ('matcher' in filter) return undefined
  switch (filter.type) {
    case 'Orphan': {
      return t('pageBrowser.filter.facetOrphanDesc')
    }
    case 'Stub': {
      return t('pageBrowser.filter.facetStubDesc')
    }
    case 'HasNoInboundLinks': {
      return t('pageBrowser.filter.facetHasNoInboundLinksDesc')
    }
    case 'BlockType':
    case 'CaseSensitive':
    case 'ChildOf':
    case 'Created':
    case 'DueDate':
    case 'HasProperty':
    case 'LastEdited':
    case 'LinkedFrom':
    case 'LinksTo':
    case 'PathGlob':
    case 'Priority':
    case 'Regex':
    case 'Scheduled':
    case 'Snippet':
    case 'Space':
    case 'State':
    case 'Tag':
    case 'TagOrRef':
    case 'TagUnder':
    case 'WholeWord': {
      return undefined
    }
  }
}

/** The conditions of a nested filter in one line, worded as the query's own summary. */
function matcherSummary(
  expr: FilterExpr,
  t: TFunction,
  leafSummary: (leaf: FilterPrimitive) => string,
): string {
  if (expr.type === 'Leaf') return leafSummary(expr.primitive)
  const inner = (child: FilterExpr): string => {
    const text = matcherSummary(child, t, leafSummary)
    return 'children' in child && child.children.length > 1 ? `(${text})` : text
  }
  if (expr.type === 'Not') return t('advancedQuery.summary.not', { term: inner(expr.child) })
  const word = t(expr.type === 'And' ? 'advancedQuery.summary.and' : 'advancedQuery.summary.or')
  return expr.children.map(inner).join(` ${word} `)
}

function relatedSummary(
  filter: Extract<FilterPrimitive, { matcher: FilterExpr }>,
  t: TFunction,
  leafSummary: (leaf: FilterPrimitive) => string,
): string {
  const matcher = matcherSummary(filter.matcher, t, leafSummary)
  if (filter.type === 'HasParentMatching')
    return t('pageBrowser.filter.summaryHasParentMatching', { matcher })
  switch (filter.by.type) {
    case 'Page': {
      return t('pageBrowser.filter.summaryOnPage', { matcher })
    }
    case 'LinksTo': {
      return t('pageBrowser.filter.summaryLinksToMatching', { matcher })
    }
    case 'LinkedFrom': {
      return t('pageBrowser.filter.summaryLinkedFromMatching', { matcher })
    }
    case 'Below': {
      return t('pageBrowser.filter.summaryBelow', { matcher })
    }
    case 'Property': {
      return t('pageBrowser.filter.summaryPropertyMatching', {
        key: formatPropertyName(filter.by.key, t),
        matcher,
      })
    }
  }
}

export function pageFilterSummary(
  filter: FilterPrimitive,
  t: TFunction,
  tagResolver?: (id: string) => string,
  /**
   * Resolves a page/block ULID to its title for the relational
   * `LinksTo` / `LinkedFrom` chips, and for a `Ref`-valued
   * `HasProperty` operand, which is a page ULID for the same reason. SEPARATE
   * from `tagResolver` because the relational ids are page/block ids (resolved
   * via the global resolve store), not tag ids; conflating them would route the
   * `tag:` chip through the wrong resolver. Falls back to the raw id when absent.
   */
  refResolver?: (id: string) => string,
): string {
  const leafSummary = (leaf: FilterPrimitive): string =>
    pageFilterSummary(leaf, t, tagResolver, refResolver)
  if ('matcher' in filter) return relatedSummary(filter, t, leafSummary)
  switch (filter.type) {
    case 'Tag': {
      return t('pageBrowser.filter.summaryTag', { tag: resolved(tagResolver, filter.tag) })
    }
    case 'PathGlob': {
      return pathGlobSummary(filter, t)
    }
    case 'HasProperty': {
      return hasPropertySummary(filter, t, refResolver)
    }
    case 'LastEdited': {
      return lastEditedSummary(filter.spec, t)
    }
    case 'Space': {
      return t('pageBrowser.filter.summarySpace')
    }
    case 'Priority': {
      return prioritySummary(filter, t)
    }
    case 'State': {
      return stateSummary(filter, t)
    }
    case 'BlockType': {
      return blockTypeSummary(filter, t)
    }
    case 'DueDate': {
      return datePredicateSummary(t('pageBrowser.filter.summaryDuePrefix'), filter.predicate, t)
    }
    case 'Scheduled': {
      return datePredicateSummary(
        t('pageBrowser.filter.summaryScheduledPrefix'),
        filter.predicate,
        t,
      )
    }
    case 'Created': {
      return createdSummary(filter, t)
    }
    case 'LinksTo': {
      // `target` is a ULID; resolve to the page title (same resolver the
      // grouped-results headers use), falling back to the raw id.
      return t('pageBrowser.filter.summaryLinksTo', {
        target: resolved(refResolver, filter.target),
      })
    }
    case 'LinkedFrom': {
      return t('pageBrowser.filter.summaryLinkedFrom', {
        source: resolved(refResolver, filter.source),
      })
    }
    case 'Orphan': {
      return t('pageBrowser.filter.facetOrphan')
    }
    case 'Stub': {
      return t('pageBrowser.filter.facetStub')
    }
    case 'HasNoInboundLinks': {
      return t('pageBrowser.filter.facetHasNoInboundLinks')
    }
    case 'CaseSensitive':
    case 'ChildOf':
    case 'Regex':
    case 'Snippet':
    case 'TagOrRef':
    case 'TagUnder':
    case 'WholeWord':
    default: {
      // Search-only primitives never reach the Pages surface (allow-list
      // gate). The default stays: a saved view's or `v2:` query's leaf is only
      // checked to be an object, so its `type` can be one this build lacks.
      return t('pageBrowser.filter.summaryUnknown')
    }
  }
}

export function PageBrowserFilterRow({
  filters,
  onAddFilter,
  onRemoveFilter,
  onClearAll,
  filterLabel,
  hidePagesFacets,
  showAdvancedFacets,
  line,
}: PageBrowserFilterRowProps): React.ReactElement {
  const { t } = useTranslation()
  const hasChips = filters.length > 0

  return (
    <FilterBar
      className="page-browser-filter-row"
      data-testid="page-browser-filter-row"
      hasChips={hasChips}
      line={line}
      chips={
        <ul
          aria-label={t('pageBrowser.filter.appliedFiltersLabel')}
          className="contents list-none m-0 p-0"
        >
          {filters.map((filter, index) => {
            const label = filterLabel ? filterLabel(filter) : pageFilterSummary(filter, t)
            const info = pageFilterChipInfo(filter, t)
            return (
              <li key={filter._addId} className="contents">
                <FilterPill
                  label={label}
                  onRemove={() => onRemoveFilter(index)}
                  removeAriaLabel={t('pageBrowser.filter.removeFilter', { label })}
                  groupAriaLabel={t('pageBrowser.filter.filterGroup', { label })}
                />
                {info !== undefined && (
                  <InfoPopover
                    variant="icon"
                    ariaLabel={t('pageBrowser.filter.aboutFilter', { label })}
                    content={info}
                  />
                )}
              </li>
            )
          })}
        </ul>
      }
      addFilter={
        <AddFilterPopover
          onAddFilter={onAddFilter}
          warnManyFilters={filters.length >= MAX_PAGE_FILTERS}
          {...(hidePagesFacets !== undefined ? { hidePagesFacets } : {})}
          {...(showAdvancedFacets !== undefined ? { showAdvancedFacets } : {})}
        />
      }
      onClearAll={onClearAll}
    />
  )
}
