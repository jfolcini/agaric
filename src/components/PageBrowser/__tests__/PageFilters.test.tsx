import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { PageFilters, type PageFiltersProps } from '@/components/PageBrowser/PageFilters'
import type { PageFilterWithKey } from '@/lib/filters/page-filter-with-key'
import { EXCLUDE_JOURNAL_PAGES_FILTER } from '@/stores/pageBrowserFilters'

const device = vi.hoisted(() => ({ touch: true, phone: true }))
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => device.touch }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => device.phone }))

const JOURNAL: PageFilterWithKey = { ...EXCLUDE_JOURNAL_PAGES_FILTER, _addId: 0 }
const STUB: PageFilterWithKey = { type: 'Stub', _addId: 1 }
const ORPHAN: PageFilterWithKey = { type: 'Orphan', _addId: 2 }

function renderFilters(props: Partial<PageFiltersProps> = {}) {
  const calls = { onAddFilter: vi.fn(), onRemoveFilter: vi.fn(), onClearAll: vi.fn() }
  const view = render(
    <PageFilters place="body" hasPages loading={false} filters={[JOURNAL]} {...calls} {...props} />,
  )
  return { ...view, ...calls }
}

const pills = () => screen.queryAllByRole('group').map((pill) => pill.textContent)

beforeEach(() => {
  device.touch = true
  device.phone = true
})

describe('PageFilters', () => {
  it.each([
    ['a tablet', true, false],
    ['a narrow window with a mouse', false, true],
  ])('on %s is a row under the header, the journal filter a chip in it', (_, touch, phone) => {
    device.touch = touch
    device.phone = phone
    const { unmount } = renderFilters()
    expect(screen.getByRole('button', { name: 'Add filter' })).toBeInTheDocument()
    expect(pills()).toEqual(['Exclude journal pages'])
    unmount()
    expect(renderFilters({ place: 'header' }).container).toBeEmptyDOMElement()
  })

  it('off a phone is absent without a page and without a filter, but stays while the list reloads', () => {
    device.touch = false
    const none = renderFilters({ hasPages: false, filters: [] })
    expect(none.container).toBeEmptyDOMElement()
    none.unmount()
    renderFilters({ hasPages: false })
    expect(pills()).toEqual(['Exclude journal pages'])
    cleanup()
    renderFilters({ hasPages: false, loading: true, filters: [] })
    expect(screen.getByRole('button', { name: 'Add filter' })).toBeInTheDocument()
  })

  // The list is empty while it reloads after the last filter went.
  it('on a phone keeps the open sheet while there is no page and no filter', async () => {
    const user = userEvent.setup()
    const props = {
      place: 'header' as const,
      onAddFilter: vi.fn(),
      onRemoveFilter: vi.fn(),
      onClearAll: vi.fn(),
    }
    const { rerender } = render(
      <PageFilters {...props} hasPages loading={false} filters={[STUB]} />,
    )
    await user.click(screen.getByRole('button', { name: 'Filters, 1 active' }))
    rerender(<PageFilters {...props} hasPages={false} loading filters={[]} />)
    expect(screen.getByRole('dialog', { name: 'Filters' })).toBeInTheDocument()
  })

  it('on a phone has the added filters alone under the header, each removing itself', async () => {
    const user = userEvent.setup()
    expect(renderFilters().container).toBeEmptyDOMElement()
    const { container, onRemoveFilter } = renderFilters({ filters: [STUB, JOURNAL, ORPHAN] })
    expect(pills()).toEqual(['Empty page', 'No links in or out'])
    expect(screen.queryByRole('button', { name: 'Add filter' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Remove filter No links in or out' }))
    expect(onRemoveFilter).toHaveBeenCalledExactlyOnceWith(2)
    expect(await axe(container)).toHaveNoViolations()
  })

  it('on a phone switches the journal filter in the sheet, which has Add filter too', async () => {
    const user = userEvent.setup()
    const on = renderFilters({ place: 'header', filters: [STUB, JOURNAL] })
    await user.click(screen.getByRole('button', { name: 'Filters, 1 active' }))
    const sheet = within(screen.getByRole('dialog', { name: 'Filters' }))
    expect(sheet.getByRole('button', { name: 'Add filter' })).toBeInTheDocument()
    expect(sheet.queryByRole('group', { name: /journal/i })).toBeNull()
    const toggle = sheet.getByRole('switch', { name: 'Exclude journal pages' })
    expect(toggle).toBeChecked()
    await user.click(toggle)
    expect(on.onRemoveFilter).toHaveBeenCalledExactlyOnceWith(1)
    on.unmount()

    const off = renderFilters({ place: 'header', filters: [] })
    await user.click(screen.getByRole('button', { name: 'Filters' }))
    await user.click(screen.getByRole('switch', { name: 'Exclude journal pages' }))
    expect(off.onAddFilter).toHaveBeenCalledExactlyOnceWith(EXCLUDE_JOURNAL_PAGES_FILTER)
  })
})
