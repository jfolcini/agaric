/**
 * Filter chip row.
 *
 * Renders one chip per `FilterToken` in the parsed AST. The chip
 * label mirrors the canonical token source (`tag:#name`, `path:…`,
 * `not-path:…`); invalid tokens get a red-styled chip with the
 * tooltip carrying the typed error. A filter that a `NOT` turns around has
 * the word before it, or its chip would say the opposite.
 *
 * Clicking the `×` removes that token from the query string via the
 * supplied `onRemove(index)` callback. The parent owns the query
 * string; this component is a pure projection.
 */

import type React from 'react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { FilterBar } from '@/components/filters/FilterBar'
import { FilterPill } from '@/components/ui/filter-pill'
import type { FilterNode, FilterToken } from '@/lib/search-query'
import { tokenKey, tokenSource } from '@/lib/search-query'
import { cn } from '@/lib/utils'

export interface FilterChipRowProps {
  filters: FilterToken[]
  /** The tree over `filters`, for a query with an `OR` or a `NOT` between them. */
  expr?: FilterNode | undefined
  onRemove: (index: number) => void
  onClearAll: () => void
  addFilter?: React.ReactNode
  /** `FilterBar`'s `line`, with the error of an invalid filter under it. */
  line?: boolean
}

/** The indices of the filters under an odd number of `NOT`s. */
function negatedIndices(node: FilterNode, negated = false): number[] {
  switch (node.kind) {
    case 'token': {
      return negated ? [node.index] : []
    }
    case 'not': {
      return negatedIndices(node.child, !negated)
    }
    case 'and':
    case 'or': {
      return node.children.flatMap((child) => negatedIndices(child, negated))
    }
  }
}

/**
 * Quiet period before the shared `role="alert"` region reflects the current
 * invalid-token set. The chip row is a projection of the LIVE query AST
 * (SearchPanel parses on every keystroke), so a token is transiently
 * `invalid` while the user is mid-token (`tag:` before the value, `due:2`
 * before a full date). Announcing each keystroke would spam assertive
 * live-region output; instead the alert only surfaces once the invalid state
 * has settled. 300ms matches SearchPanel's canonical input debounce (the
 * observed settle window already used for search execution on this surface).
 */
const INVALID_ALERT_SETTLE_MS = 300

export function FilterChipRow({
  filters,
  expr,
  onRemove,
  onClearAll,
  addFilter,
  line = false,
}: FilterChipRowProps): React.ReactElement | null {
  const { t } = useTranslation()
  const hasFilters = filters.length > 0
  const negated = new Set(expr ? negatedIndices(expr) : [])
  // Invalid tokens surfaced in a single shared row-level `role="alert"` region
  // (see below). One inline alert per pill would fragment the flex-wrap chip
  // bar into competing live regions and add visual noise; a single summarizing
  // alert mirrors InPageFind's single regex-error region and fits the design.
  const invalidTokens = filters.filter((token) => token.kind === 'invalid')
  // The alert content only updates after the invalid set has been stable for
  // INVALID_ALERT_SETTLE_MS (see the constant's doc comment): transient
  // mid-typing invalid states (`tag:` → `tag:#u`) never reach the live
  // region. Clearing is immediate — once every token is valid the error line
  // must not linger.
  const errorMessage = invalidTokens
    .map((token) =>
      t('search.invalidFilterError', {
        label: tokenSource(token),
        error: token.kind === 'invalid' ? token.error : '',
      }),
    )
    .join('; ')
  const [settledErrorMessage, setSettledErrorMessage] = useState('')
  useEffect(() => {
    if (errorMessage === '') {
      // oxlint-disable-next-line react/set-state-in-effect -- clears the shared alert region immediately while the non-empty branch publishes on a 300 ms timer; a derived value would announce mid-typing; see #4407
      setSettledErrorMessage('')
      return undefined
    }
    const timer = setTimeout(() => {
      setSettledErrorMessage(errorMessage)
    }, INVALID_ALERT_SETTLE_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [errorMessage])
  if (!hasFilters && !addFilter) return null

  return (
    <fieldset
      className={cn(
        // `min-w-0` resets the fieldset's UA `min-inline-size: min-content`.
        'min-w-0',
        hasFilters && !line && 'rounded-lg border bg-muted/40 p-2',
      )}
      data-testid="filter-chip-bar"
      aria-label={t('search.filtersActive')}
    >
      <FilterBar
        hasChips={hasFilters}
        line={line}
        chips={filters.map((token, index) => {
          const label = negated.has(index) ? `NOT ${tokenSource(token)}` : tokenSource(token)
          const isInvalid = token.kind === 'invalid'
          const error = token.kind === 'invalid' ? token.error : undefined
          // Invalid chip styling: red border + aria-invalid + tooltip
          // Carrying the typed error. Matches chip pattern.
          const invalidClass = isInvalid
            ? 'border-destructive/60 bg-destructive/10 text-destructive aria-invalid:border-destructive'
            : undefined
          return (
            <FilterPill
              key={tokenKey(token)}
              label={label}
              removeAriaLabel={t('search.removeFilter', { token: label })}
              onRemove={() => onRemove(index)}
              // Keeps the search input focused: its blur closes the history
              // dropdown above, which moves the pill from under the pointer
              // before the click on its remove button.
              onMouseDown={(e) => e.preventDefault()}
              // Thread aria-invalid to the Badge so its `aria-invalid:border-destructive`
              // variant goes live. The error itself shows in the alert below.
              {...(isInvalid ? { 'aria-invalid': true } : {})}
              groupAriaLabel={
                isInvalid
                  ? // Accessible name carries the parser error, not just "invalid".
                    t('search.invalidFilterWithError', { label, error: error ?? '' })
                  : t('search.filterGroupLabel', { value: label })
              }
              {...(invalidClass ? { className: invalidClass } : {})}
            />
          )
        })}
        addFilter={addFilter}
        onClearAll={onClearAll}
      />
      {/* Shared visible + programmatic error surface for invalid chips.
          `role="alert"` announces newly-invalid filters (matches InPageFind's
          regex-error region). */}
      {settledErrorMessage !== '' && (
        <p
          role="alert"
          data-testid="filter-chip-errors"
          className="mt-1.5 mb-0 text-xs text-destructive"
        >
          {settledErrorMessage}
        </p>
      )}
    </fieldset>
  )
}
