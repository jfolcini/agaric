import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { PageRefInput } from '@/components/PageBrowser/add-filter/editors'
import { keyFor, useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

const TARGET = '00000000000000000000PAGE02'

function cacheTitle(title: string) {
  useResolveStore.setState({
    cache: new Map([[keyFor(null, TARGET), { title, deleted: false, resolved: true }]]),
    version: useResolveStore.getState().version + 1,
  })
}

beforeEach(() => {
  // No active space: the page picker lists nothing and asks for nothing.
  useSpaceStore.setState({ currentSpaceId: null })
  cacheTitle('Old title')
})

afterEach(() => localStorage.clear())

describe('PageRefInput', () => {
  it("names a selected journal page in the user's date format", () => {
    localStorage.setItem('journal-date-format', 'dd/MM/yyyy')
    cacheTitle('2026-06-17')
    render(<PageRefInput value={TARGET} onChange={vi.fn()} />)
    expect(screen.getByTestId('page-ref-selected')).toHaveTextContent('17/06/2026')
  })

  it("follows the selected page's title when the resolve cache changes it", async () => {
    const { container } = render(<PageRefInput value={TARGET} onChange={vi.fn()} />)
    const selected = screen.getByTestId('page-ref-selected')
    expect(selected).toHaveTextContent('Old title')

    act(() => cacheTitle('New title'))

    expect(selected).toHaveTextContent('New title')
    expect(await axe(container)).toHaveNoViolations()
  })
})
