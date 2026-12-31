/**
 * Tests for `ResultCountSummary` — the "N matches in M pages" string
 * Above the first search-result group.
 *
 * 0 matches renders nothing (SearchPanel handles empty elsewhere via
 * its empty state); otherwise matches and pages each take their own
 * singular or plural noun.
 */

import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { ResultCountSummary } from '@/components/search/ResultCountSummary'

describe('ResultCountSummary', () => {
  it('renders nothing for 0 matches', () => {
    const { container } = render(
      <ResultCountSummary matchCount={0} pageCount={0} hasMore={false} />,
    )
    expect(container.firstChild).toBeNull()
  })

  it.each([
    [1, 1, '1 match in 1 page'],
    [9, 3, '9 matches in 3 pages'],
    [50, 1, '50 matches in 1 page'],
    [1, 2, '1 match in 2 pages'],
    [1, 0, '1 match'],
    [2, 0, '2 matches'],
  ])('renders %i match(es) over %i page(s) as "%s"', (matchCount, pageCount, text) => {
    render(<ResultCountSummary matchCount={matchCount} pageCount={pageCount} hasMore={false} />)
    expect(screen.getByTestId('search-result-count-summary').textContent).toBe(text)
  })

  it('says the loaded matches are not all while there are more', () => {
    render(<ResultCountSummary matchCount={50} pageCount={21} hasMore />)
    expect(screen.getByTestId('search-result-count-summary').textContent).toBe('First 50 matches')
  })

  it('exposes a stable `data-testid` for integration tests', () => {
    render(<ResultCountSummary matchCount={3} pageCount={2} hasMore={false} />)
    expect(screen.getByTestId('search-result-count-summary')).toBeInTheDocument()
  })
})
