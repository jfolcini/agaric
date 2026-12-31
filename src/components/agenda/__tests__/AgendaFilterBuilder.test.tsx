/**
 * Tests for AgendaFilterBuilder: the chips, and the agenda's rows and forms in
 * the shared *Add filter* menu.
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { type ReactElement, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  type CommandReturns,
  mockInvokeCommands,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import { propertyHandlers } from '@/__tests__/helpers/properties'
import type {
  AgendaFilter,
  AgendaFilterBuilderProps,
} from '@/components/agenda/AgendaFilterBuilder'
// Radix Select is mocked globally via the shared mock in src/test-setup.ts
// (see src/__tests__/mocks/ui-select.tsx).
import { AgendaFilterBuilder } from '@/components/agenda/AgendaFilterBuilder'
import { _resetPropertyKeysCacheForTest } from '@/hooks/usePropertyKeysCache'
import { getTaskStates } from '@/lib/filter-dimension-metadata'
import { i18n, t } from '@/lib/i18n'
import { agenda } from '@/lib/i18n/de/agenda'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

function stubInvoke(handlers: Readonly<TypedInvokeHandlers>): void {
  mockedInvoke.mockImplementation(mockInvokeCommands({ ...propertyHandlers({}), ...handlers }))
}

/**
 * A `list_all_tags_in_space` row. The stubs here used to omit `updated_at`,
 * which `TagCacheRow` always carries.
 */
function tagRow(
  tagId: string,
  name: string,
  usageCount: number,
): CommandReturns['list_all_tags_in_space'][number] {
  return { tag_id: tagId, name, usage_count: usageCount, updated_at: '2026-01-01T00:00:00Z' }
}

const defaultProps: AgendaFilterBuilderProps = {
  filters: [],
  onFiltersChange: vi.fn(),
}

function renderBuilder(overrides?: Partial<AgendaFilterBuilderProps>) {
  const props = { ...defaultProps, ...overrides }
  return render(<AgendaFilterBuilder {...props} />)
}

beforeEach(() => {
  vi.clearAllMocks()
  // PropertyValuePicker reads from a module-level shared
  // cache. Reset between tests so each case observes its own
  // `invoke('list_property_keys')` fetch.
  _resetPropertyKeysCacheForTest()
  useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
})

describe('AgendaFilterBuilder', () => {
  // An icon that labels a button sits inside it, not beside it.
  it('draws its funnel inside the Add filter button, with no standalone icon', () => {
    const { container } = renderBuilder()

    const addButton = screen.getByRole('button', { name: 'Add filter' })
    expect(addButton.querySelectorAll('svg')).toHaveLength(1)
    for (const icon of container.querySelectorAll('svg')) {
      expect(icon.closest('button')).not.toBeNull()
    }
  })

  // -----------------------------------------------------------------------
  // 1. Empty state
  // -----------------------------------------------------------------------
  it('renders empty state with "+ Add filter" button', () => {
    renderBuilder()
    expect(screen.getByRole('button', { name: 'Add filter' })).toBeInTheDocument()
    // No chips should be visible
    expect(screen.queryByLabelText(/Applied filters/)).not.toBeInTheDocument()
  })

  // -----------------------------------------------------------------------
  // 2. Shows filter chip when filter is provided
  // -----------------------------------------------------------------------
  it('shows filter chip when filter is provided', () => {
    const filters: AgendaFilter[] = [{ dimension: 'status', values: ['TODO'] }]
    renderBuilder({ filters })

    const list = screen.getByLabelText(t('agendaFilter.appliedFilters'))
    expect(list).toBeInTheDocument()
    expect(within(list).getByText('State: TODO')).toBeInTheDocument()
  })

  // -----------------------------------------------------------------------
  // 3. Chip shows dimension label and values (multiple values)
  // -----------------------------------------------------------------------
  it('chip displays dimension label and comma-separated values', () => {
    const filters: AgendaFilter[] = [{ dimension: 'status', values: ['TODO', 'DOING'] }]
    renderBuilder({ filters })

    expect(screen.getByText('State: TODO, DOING')).toBeInTheDocument()
  })

  // -----------------------------------------------------------------------
  // 4. X button removes filter
  // -----------------------------------------------------------------------
  it('removes filter when X button is clicked', async () => {
    const user = userEvent.setup()
    const onFiltersChange = vi.fn()
    const filters: AgendaFilter[] = [
      { dimension: 'status', values: ['TODO'] },
      { dimension: 'priority', values: ['1'] },
    ]
    renderBuilder({ filters, onFiltersChange })

    // Click the X on the State chip
    await user.click(
      screen.getByLabelText(
        t('agendaFilter.removeFilterLabel', { label: t('agendaFilter.status') }),
      ),
    )

    expect(onFiltersChange).toHaveBeenCalledWith([{ dimension: 'priority', values: ['1'] }])
  })

  it('names the priorities as the rows do, in the chip and in its choices (#8049)', async () => {
    const user = userEvent.setup()
    const onFiltersChange = vi.fn()
    renderBuilder({ filters: [{ dimension: 'priority', values: ['1', '3'] }], onFiltersChange })

    await user.click(screen.getByText('Priority: P1, P3'))
    const group = screen.getByRole('group', { name: /Priority options/i })
    await user.click(within(group).getByRole('checkbox', { name: 'P2' }))
    expect(onFiltersChange).toHaveBeenCalledWith([
      expect.objectContaining({ dimension: 'priority', values: ['1', '3', '2'] }),
    ])
  })

  it('drops the chip whose last value was cleared, once its choices close (#8049)', async () => {
    const user = userEvent.setup()
    function Held(): ReactElement {
      const [filters, setFilters] = useState<AgendaFilter[]>([
        { dimension: 'status', values: ['TODO'] },
      ])
      return <AgendaFilterBuilder filters={filters} onFiltersChange={setFilters} />
    }
    render(<Held />)
    const chips = screen.getByRole('list', { name: t('agendaFilter.appliedFilters') })
    await user.click(within(chips).getByText('State: TODO'))
    await user.click(screen.getByRole('checkbox', { name: 'TODO' }))
    expect(within(chips).getByText('State')).toBeInTheDocument()

    await user.click(screen.getByRole('checkbox', { name: 'DONE' }))
    await user.keyboard('{Escape}')
    expect(within(chips).getByText('State: DONE')).toBeInTheDocument()

    await user.click(within(chips).getByText('State: DONE'))
    await user.click(screen.getByRole('checkbox', { name: 'DONE' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByText(/^State/)).not.toBeInTheDocument()
  })

  // -----------------------------------------------------------------------
  // 5. "Filters combined with AND" label with 2+ filters
  // -----------------------------------------------------------------------
  it('shows "Filters combined with AND" label when 2+ filters active', () => {
    const filters: AgendaFilter[] = [
      { dimension: 'status', values: ['TODO'] },
      { dimension: 'priority', values: ['1'] },
    ]
    renderBuilder({ filters })

    expect(screen.getByText(t('agendaFilter.combinedWithAnd'))).toBeInTheDocument()
  })

  it('does not show "Filters combined with AND" with only 1 filter', () => {
    const filters: AgendaFilter[] = [{ dimension: 'status', values: ['TODO'] }]
    renderBuilder({ filters })

    expect(screen.queryByText(t('agendaFilter.combinedWithAnd'))).not.toBeInTheDocument()
  })

  // -----------------------------------------------------------------------
  // 6. Add filter dropdown shows all dimension options
  // -----------------------------------------------------------------------
  it('offers a row for each of the eight filters', async () => {
    const user = userEvent.setup()
    renderBuilder()

    await user.click(screen.getByRole('button', { name: 'Add filter' }))

    const menu = await screen.findByRole('dialog', { name: 'Add filter' })
    const rows = within(menu).getAllByRole('button')
    expect(rows.map((row) => row.querySelector('span')?.textContent)).toEqual([
      'State',
      'Priority',
      'Due date',
      'Scheduled date',
      'Completed date',
      'Created date',
      'Tag',
      'Property',
    ])
  })

  // -----------------------------------------------------------------------
  // Each dimension item shows its description as visible text
  // -----------------------------------------------------------------------
  it("says what a filter is about above its form: a due date is not the day it's scheduled", async () => {
    const user = userEvent.setup()
    renderBuilder()

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    await user.click(screen.getByText(t('agendaFilter.dueDate')))

    expect(screen.getByText(t('filter.dimension.dueDate.description'))).toBeInTheDocument()
    expect(await axe(screen.getByRole('dialog'))).toHaveNoViolations()
  })

  // -----------------------------------------------------------------------
  // 7. Selecting State dimension shows TODO/DOING/DONE checkboxes
  // -----------------------------------------------------------------------
  it('selecting State dimension shows TODO/DOING/DONE checkboxes', async () => {
    const user = userEvent.setup()
    renderBuilder()

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    await user.click(screen.getByText(t('agendaFilter.status')))

    const group = screen.getByRole('group', { name: /State options/i })
    expect(within(group).getByRole('checkbox', { name: 'TODO' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'DOING' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'DONE' })).toBeInTheDocument()
  })

  // -----------------------------------------------------------------------
  // 8. A11y audit passes
  // -----------------------------------------------------------------------
  it('has no a11y violations with no filters', async () => {
    const { container } = renderBuilder()
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations with active filters', async () => {
    const { container } = renderBuilder({
      filters: [
        { dimension: 'status', values: ['TODO', 'DOING'] },
        { dimension: 'priority', values: ['1'] },
      ],
    })
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // -----------------------------------------------------------------------
  // 9. Selecting Priority dimension shows P1/P2/P3 checkboxes
  // -----------------------------------------------------------------------
  it('selecting Priority dimension shows P1/P2/P3 checkboxes', async () => {
    const user = userEvent.setup()
    renderBuilder()

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    await user.click(screen.getByText(t('agendaFilter.priority')))

    const group = screen.getByRole('group', { name: /Priority options/i })
    expect(within(group).getByRole('checkbox', { name: 'P1' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'P2' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'P3' })).toBeInTheDocument()
  })

  // -----------------------------------------------------------------------
  // 10. Tag dimension shows the shared tag search
  // -----------------------------------------------------------------------
  it('selecting Tag dimension shows the tag search', async () => {
    stubInvoke({ list_all_tags_in_space: () => [] })
    const user = userEvent.setup()
    renderBuilder()

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    await user.click(screen.getByText(t('agendaFilter.tag')))

    expect(screen.getByRole('combobox', { name: t('search.searchTags') })).toBeInTheDocument()
  })

  it('adds a tag filter via search and selection', async () => {
    stubInvoke({
      list_all_tags_in_space: () => [
        tagRow('TAG_1', 'work', 5),
        tagRow('TAG_2', 'workout', 2),
        tagRow('TAG_3', 'home', 1),
      ],
    })

    const user = userEvent.setup()
    const onFiltersChange = vi.fn()
    renderBuilder({ onFiltersChange })

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    await user.click(screen.getByText(t('agendaFilter.tag')))

    await screen.findByRole('option', { name: 'home' })
    await user.type(screen.getByRole('combobox'), 'wor')

    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(2)
    await user.click(options[0] as HTMLElement)
    // The pick is the agenda's value: a name, marked in the list.
    expect(screen.getByRole('option', { name: 'work' })).toHaveAttribute('aria-checked', 'true')

    await user.click(screen.getByRole('button', { name: 'Add' }))

    // Added filters carry a frontend-only `_addId` React-key stamp.
    expect(onFiltersChange).toHaveBeenCalledWith([
      expect.objectContaining({ dimension: 'tag', values: ['work'], _addId: expect.any(Number) }),
    ])
  })

  // -----------------------------------------------------------------------
  // 11. Already-used dimensions are disabled
  // -----------------------------------------------------------------------
  it('disables already-used dimensions in the add filter picker', async () => {
    const user = userEvent.setup()
    const filters: AgendaFilter[] = [{ dimension: 'status', values: ['TODO'] }]
    renderBuilder({ filters })

    await user.click(screen.getByRole('button', { name: 'Add filter' }))

    const statusBtn = screen.getByText(t('agendaFilter.status')).closest('button')
    expect(statusBtn).toBeDisabled()

    const priorityBtn = screen.getByText(t('agendaFilter.priority')).closest('button')
    expect(priorityBtn).not.toBeDisabled()
  })

  // -----------------------------------------------------------------------
  // 12. Full add-filter flow (select dimension + check values + apply)
  // -----------------------------------------------------------------------
  it('adds a filter via the full popover flow', async () => {
    const user = userEvent.setup()
    const onFiltersChange = vi.fn()
    renderBuilder({ onFiltersChange })

    // Open the add filter popover
    await user.click(screen.getByRole('button', { name: 'Add filter' }))

    // Pick the State dimension
    await user.click(screen.getByText(t('agendaFilter.status')))

    // Check TODO and DOING
    await user.click(screen.getByRole('checkbox', { name: 'TODO' }))
    await user.click(screen.getByRole('checkbox', { name: 'DOING' }))

    // Apply
    await user.click(screen.getByRole('button', { name: 'Add' }))

    // Added filters carry a frontend-only `_addId` React-key stamp.
    expect(onFiltersChange).toHaveBeenCalledWith([
      expect.objectContaining({
        dimension: 'status',
        values: ['TODO', 'DOING'],
        _addId: expect.any(Number),
      }),
    ])
  })

  // -----------------------------------------------------------------------
  // 13. Apply button is disabled until values are selected
  // -----------------------------------------------------------------------
  it('apply button is disabled until at least one value is selected', async () => {
    const user = userEvent.setup()
    renderBuilder()

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    await user.click(screen.getByText(t('agendaFilter.status')))

    const applyBtn = screen.getByRole('button', { name: 'Add' })
    expect(applyBtn).toBeDisabled()

    // Check a value
    await user.click(screen.getByRole('checkbox', { name: 'TODO' }))
    expect(applyBtn).not.toBeDisabled()
  })

  // -----------------------------------------------------------------------
  // 14. Fieldset has proper sr-only legend
  // -----------------------------------------------------------------------
  it('renders sr-only legend inside fieldset', () => {
    const { container } = renderBuilder()
    const legend = container.querySelector('fieldset legend')
    expect(legend).toBeInTheDocument()
    expect(legend).toHaveTextContent(t('agendaFilter.agendaFilters'))
    expect(legend).toHaveClass('sr-only')
  })

  // -----------------------------------------------------------------------
  // 15. Does not render applied filters list when no filters active
  // -----------------------------------------------------------------------
  it('does not render applied filters list when no filters active', () => {
    const { container } = renderBuilder()
    expect(
      container.querySelector(`ul[aria-label="${t('agendaFilter.appliedFilters')}"]`),
    ).not.toBeInTheDocument()
  })

  // -----------------------------------------------------------------------
  // 16. dueDate dimension shows all 6 choices including new presets
  // -----------------------------------------------------------------------
  it('dueDate dimension shows all 6 choices including new presets', async () => {
    const user = userEvent.setup()
    renderBuilder()

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    await user.click(screen.getByText(t('agendaFilter.dueDate')))

    const group = screen.getByRole('group', { name: /Due date options/i })
    expect(within(group).getByRole('checkbox', { name: 'Today' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'This week' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'Overdue' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'Next 7 days' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'Next 14 days' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'Next 30 days' })).toBeInTheDocument()
  })

  // -----------------------------------------------------------------------
  // 17. scheduledDate dimension shows same 6 choices as dueDate
  // -----------------------------------------------------------------------
  it('scheduledDate dimension shows same 6 choices as dueDate', async () => {
    const user = userEvent.setup()
    renderBuilder()

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    await user.click(screen.getByText(t('agendaFilter.scheduledDate')))
    const group = screen.getByRole('group', { name: /Scheduled date options/i })
    expect(within(group).getByRole('checkbox', { name: 'Today' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'This week' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'Overdue' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'Next 7 days' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'Next 14 days' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'Next 30 days' })).toBeInTheDocument()
  })

  it('completedDate dimension shows past-oriented choices', async () => {
    const user = userEvent.setup()
    renderBuilder()

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    await user.click(screen.getByText(t('agendaFilter.completedDate')))

    const group = screen.getByRole('group', { name: /Completed date options/i })
    expect(within(group).getByRole('checkbox', { name: 'Today' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'This week' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'Last 7 days' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'Last 30 days' })).toBeInTheDocument()
  })

  it.each([
    ['the untouched State', ['TODO', 'DOING'], ['DONE']],
    ['a State the user set', ['TODO'], ['TODO']],
  ])('completedDate added to %s', async (_what, state, states) => {
    const user = userEvent.setup()
    const onFiltersChange = vi.fn()
    renderBuilder({ filters: [{ dimension: 'status', values: state }], onFiltersChange })

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    await user.click(screen.getByText(t('agendaFilter.completedDate')))
    await user.click(screen.getByRole('checkbox', { name: 'This week' }))
    await user.click(screen.getByRole('button', { name: 'Add' }))

    expect(onFiltersChange).toHaveBeenCalledWith([
      expect.objectContaining({ dimension: 'status', values: states }),
      expect.objectContaining({ dimension: 'completedDate', values: ['This week'] }),
    ])
  })

  it('completedDate does not show Overdue or Next N days choices', async () => {
    const user = userEvent.setup()
    renderBuilder()

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    await user.click(screen.getByText(t('agendaFilter.completedDate')))

    const group = screen.getByRole('group', { name: /Completed date options/i })
    expect(within(group).queryByLabelText('Overdue')).not.toBeInTheDocument()
    expect(within(group).queryByLabelText('Next 7 days')).not.toBeInTheDocument()
    expect(within(group).queryByLabelText('Next 14 days')).not.toBeInTheDocument()
    expect(within(group).queryByLabelText('Next 30 days')).not.toBeInTheDocument()
  })

  // -----------------------------------------------------------------------
  // Created date dimension shows last-N presets
  // -----------------------------------------------------------------------
  it('selecting Created date dimension shows Last 7/30 days checkboxes', async () => {
    const user = userEvent.setup()
    renderBuilder()

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    await user.click(screen.getByText(t('agendaFilter.createdDate')))
    const group = screen.getByRole('group', { name: /Created date options/i })
    expect(within(group).getByRole('checkbox', { name: 'Today' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'This week' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'Last 7 days' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'Last 30 days' })).toBeInTheDocument()
  })

  it('names the date choices in the reader’s language and keeps the stored ones', async () => {
    i18n.addResourceBundle('qa', 'translation', agenda)
    await i18n.changeLanguage('qa')
    try {
      const onFiltersChange = vi.fn()
      const user = userEvent.setup()
      renderBuilder({
        filters: [
          { dimension: 'dueDate', values: ['Overdue', 'Next 7 days'] },
          { dimension: 'completedDate', values: ['Last 30 days'] },
          { dimension: 'tag', values: ['Today'] },
        ],
        onFiltersChange,
      })
      expect(screen.getByText(/^Fälligkeitsdatum: Überfällig, Nächste 7 /)).toBeInTheDocument()
      expect(screen.getByText(/: Letzte 30 /)).toBeInTheDocument()
      expect(screen.getByText('Tag: Today')).toBeInTheDocument()

      await user.click(screen.getByText(/^Fälligkeitsdatum: Überfällig, Nächste 7 /))
      await user.click(await screen.findByRole('checkbox', { name: 'Diese Woche' }))
      expect(onFiltersChange.mock.lastCall?.[0][0].values).toEqual([
        'Overdue',
        'Next 7 days',
        'This week',
      ])
    } finally {
      await i18n.changeLanguage('en')
      i18n.removeResourceBundle('qa', 'translation')
    }
  })

  // -----------------------------------------------------------------------
  // 19. getTaskStates returns the fixed locked cycle
  // -----------------------------------------------------------------------
  describe('getTaskStates', () => {
    it('returns the locked fixed cycle TODO/DOING/DONE/CANCELLED', () => {
      expect(getTaskStates()).toEqual(['TODO', 'DOING', 'DONE', 'CANCELLED'])
    })

    it('ignores legacy localStorage values', () => {
      localStorage.setItem('task_cycle', JSON.stringify([null, 'TODO', 'DOING', 'DONE', 'LEGACY']))
      try {
        expect(getTaskStates()).toEqual(['TODO', 'DOING', 'DONE', 'CANCELLED'])
      } finally {
        localStorage.removeItem('task_cycle')
      }
    })
  })

  // -----------------------------------------------------------------------
  // 20. State filter shows the fixed cycle (includes CANCELLED)
  // -----------------------------------------------------------------------
  it('status filter shows the fixed cycle including CANCELLED', async () => {
    const user = userEvent.setup()
    renderBuilder()

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    await user.click(screen.getByText(t('agendaFilter.status')))

    const group = screen.getByRole('group', { name: /State options/i })
    expect(within(group).getByRole('checkbox', { name: 'TODO' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'DOING' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'CANCELLED' })).toBeInTheDocument()
    expect(within(group).getByRole('checkbox', { name: 'DONE' })).toBeInTheDocument()
    // Legacy custom state should NOT appear — the cycle is now locked.
    expect(within(group).queryByLabelText('LEGACY')).not.toBeInTheDocument()
  })

  // -----------------------------------------------------------------------
  // 22. Selecting Property dimension shows key picker and value input
  // -----------------------------------------------------------------------
  it('selecting Property dimension shows key picker and value input', async () => {
    stubInvoke({ list_property_keys: () => ['project', 'effort', 'context'] })

    const user = userEvent.setup()
    renderBuilder()

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    await user.click(screen.getByText(t('agendaFilter.property')))

    expect(screen.getByLabelText(t('agendaFilter.propertyKey'))).toBeInTheDocument()
    expect(screen.getByLabelText(t('agendaFilter.propertyValue'))).toBeInTheDocument()
  })

  // -----------------------------------------------------------------------
  // 23. Property dimension is not disabled when already used
  // -----------------------------------------------------------------------
  it('property dimension is not disabled when already used', async () => {
    const user = userEvent.setup()
    const filters: AgendaFilter[] = [{ dimension: 'property', values: ['project:alpha'] }]
    renderBuilder({ filters })

    await user.click(screen.getByRole('button', { name: 'Add filter' }))

    const propertyBtn = screen.getByText(t('agendaFilter.property')).closest('button')
    expect(propertyBtn).not.toBeDisabled()
  })

  // -----------------------------------------------------------------------
  // 24. Property filter chip displays key = value
  // -----------------------------------------------------------------------
  it('property filter chip displays key = value', () => {
    const filters: AgendaFilter[] = [{ dimension: 'property', values: ['project:alpha'] }]
    renderBuilder({ filters })

    expect(screen.getByText('Project = alpha')).toBeInTheDocument()
  })

  // -----------------------------------------------------------------------
  // 24b. Property filter chip shows key only when no value
  // -----------------------------------------------------------------------
  it('property filter chip shows key only when no value', () => {
    const filters: AgendaFilter[] = [{ dimension: 'property', values: ['project'] }]
    renderBuilder({ filters })

    expect(screen.getByText('Project')).toBeInTheDocument()
  })

  // -----------------------------------------------------------------------
  // 24c. Property filter chip shows its formatted label
  // -----------------------------------------------------------------------
  it('property filter chip shows its formatted label', () => {
    const filters: AgendaFilter[] = [{ dimension: 'property', values: ['project:alpha'] }]
    renderBuilder({ filters })

    const editButton = screen.getByText('Project = alpha').closest('button')
    expect(editButton).toHaveTextContent('Project = alpha')
  })

  // -----------------------------------------------------------------------
  // 24d. Property filter chip aria-label uses formatted label
  // -----------------------------------------------------------------------
  it('property filter chip aria-label uses formatted label', () => {
    const filters: AgendaFilter[] = [{ dimension: 'property', values: ['project:alpha'] }]
    renderBuilder({ filters })

    const editButton = screen.getByText('Project = alpha').closest('button')
    expect(editButton).toHaveAttribute('aria-label', expect.stringContaining('Project = alpha'))
  })

  // -----------------------------------------------------------------------
  // 24e. Non-property filter chip is unchanged
  // -----------------------------------------------------------------------
  it('non-property filter chip unchanged', () => {
    const filters: AgendaFilter[] = [{ dimension: 'status', values: ['TODO'] }]
    renderBuilder({ filters })

    expect(screen.getByText('State: TODO')).toBeInTheDocument()
  })

  // -----------------------------------------------------------------------
  // 24f. non-property filter chips are named by their full label.
  // -----------------------------------------------------------------------
  it('non-property filter chip aria-label carries the full label', () => {
    const filters: AgendaFilter[] = [{ dimension: 'status', values: ['TODO'] }]
    renderBuilder({ filters })

    const editButton = screen.getByText('State: TODO').closest('button')
    expect(editButton).toHaveAttribute(
      'aria-label',
      expect.stringContaining(`${t('agendaFilter.status')}: TODO`),
    )
  })

  // -----------------------------------------------------------------------
  // Two property filters are a supported state (`property` is exempt
  // from the AddFilterPopover dimension dedup), but `key={filter.dimension}`
  // produced duplicate React keys: React warned and chip recycling could
  // target the wrong filter after a re-render. Keys now come from the
  // Stamped `_addId` (FilterPillRow's pattern).
  // -----------------------------------------------------------------------
  describe('duplicate property filter chips (#757)', () => {
    const twoPropertyFilters: AgendaFilter[] = [
      { dimension: 'property', values: ['effort:high'] },
      { dimension: 'property', values: ['context:home'] },
    ]

    it('renders two property chips without duplicate React keys', () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      renderBuilder({ filters: twoPropertyFilters })

      const list = screen.getByLabelText(t('agendaFilter.appliedFilters'))
      expect(within(list).getAllByRole('listitem')).toHaveLength(2)
      expect(within(list).getByText('Effort = high')).toBeInTheDocument()
      expect(within(list).getByText('Context = home')).toBeInTheDocument()

      // With `key={filter.dimension}` React logged "Encountered two
      // children with the same key" — the regression this pins against.
      const duplicateKeyWarnings = errorSpy.mock.calls.filter((c) =>
        String(c[0]).includes('same key'),
      )
      expect(duplicateKeyWarnings).toHaveLength(0)
      errorSpy.mockRestore()
    })

    it('removing the first property chip removes that filter, not its twin', async () => {
      const user = userEvent.setup()
      const onFiltersChange = vi.fn()
      renderBuilder({ filters: twoPropertyFilters, onFiltersChange })

      await user.click(
        screen.getByLabelText(t('agendaFilter.removeFilterLabel', { label: 'Effort = high' })),
      )

      expect(onFiltersChange).toHaveBeenCalledWith([
        expect.objectContaining({ dimension: 'property', values: ['context:home'] }),
      ])
    })

    it('removing the second property chip removes that filter, not the first', async () => {
      const user = userEvent.setup()
      const onFiltersChange = vi.fn()
      renderBuilder({ filters: twoPropertyFilters, onFiltersChange })

      await user.click(
        screen.getByLabelText(t('agendaFilter.removeFilterLabel', { label: 'Context = home' })),
      )

      expect(onFiltersChange).toHaveBeenCalledWith([
        expect.objectContaining({ dimension: 'property', values: ['effort:high'] }),
      ])
    })

    it('has no a11y violations with two property filter chips', async () => {
      const { container } = renderBuilder({ filters: twoPropertyFilters })
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })

    it('keeps the edit popover open while editing an unstamped prop-sourced filter', async () => {
      // handleUpdate must stamp via ensureAddId before
      // spreading: an unstamped filter (AgendaView's default status filter)
      // replaced by a fresh object would miss the WeakMap, get a new key,
      // and remount the chip — closing the edit popover after every value
      // toggle. Controlled harness so onFiltersChange feeds back like
      // AgendaView's useState does.
      function ControlledBuilder(): ReactElement {
        const [filters, setFilters] = useState<AgendaFilter[]>([
          { dimension: 'status', values: ['TODO'] },
        ])
        return <AgendaFilterBuilder filters={filters} onFiltersChange={setFilters} />
      }

      const user = userEvent.setup()
      render(<ControlledBuilder />)

      // Open the chip's edit popover.
      await user.click(
        screen.getByRole('button', {
          name: t('agendaFilter.editFilter', { label: `${t('agendaFilter.status')}: TODO` }),
        }),
      )
      const doing = screen.getByRole('checkbox', { name: 'DOING' })
      expect(doing).not.toBeChecked()

      // Toggle a value: handleUpdate replaces the filter object and the
      // parent re-renders. The chip's key must survive the round-trip so
      // the popover (and its checkboxes) stay mounted.
      await user.click(doing)

      expect(screen.getByRole('checkbox', { name: 'DOING' })).toBeChecked()
      expect(screen.getByRole('checkbox', { name: 'TODO' })).toBeChecked()
      expect(screen.getByText('State: TODO, DOING')).toBeInTheDocument()
    })
  })

  // -----------------------------------------------------------------------
  // UI affordance for OR-within-dimension subsumption. A valued
  // property chip whose key also has a bare is-set chip is inert (the query
  // layer drops it), so it renders greyed/disabled while staying removable.
  // -----------------------------------------------------------------------
  describe('subsumed valued property chips (#1746)', () => {
    const subsumedTitle = t('agendaFilter.valuedSubsumedByIsSet')

    it('greys/disables a valued chip subsumed by a same-key is-set chip', () => {
      const filters: AgendaFilter[] = [
        { dimension: 'property', values: ['project'] }, // is-set
        { dimension: 'property', values: ['project:alpha'] }, // subsumed valued
      ]
      renderBuilder({ filters })

      const valuedBtn = screen.getByText('Project = alpha').closest('button') as HTMLButtonElement
      expect(valuedBtn).toHaveAttribute('aria-disabled', 'true')
      expect(valuedBtn.getAttribute('aria-label')).toContain(subsumedTitle)

      // The pill chrome is visibly de-emphasised.
      const pill = valuedBtn.closest('[data-slot="filter-pill"]') as HTMLElement
      expect(pill.className).toContain('opacity-50')
    })

    it('explains a subsumed chip behind an ⓘ beside it', async () => {
      const user = userEvent.setup()
      const filters: AgendaFilter[] = [
        { dimension: 'property', values: ['project'] },
        { dimension: 'property', values: ['project:alpha'] },
      ]
      const { container } = renderBuilder({ filters })

      await user.click(
        screen.getByRole('button', {
          name: t('agendaFilter.subsumedInfoLabel', { label: 'Project = alpha' }),
        }),
      )

      expect(await screen.findByRole('dialog')).toHaveTextContent(subsumedTitle)
      expect(await axe(container)).toHaveNoViolations()
    })

    it('leaves a non-subsumed valued chip normal (no is-set on its key)', () => {
      const filters: AgendaFilter[] = [
        { dimension: 'property', values: ['project'] }, // is-set on project
        { dimension: 'property', values: ['effort:high'] }, // different key — not subsumed
      ]
      renderBuilder({ filters })

      const valuedBtn = screen.getByText('Effort = high').closest('button') as HTMLButtonElement
      expect(valuedBtn).not.toHaveAttribute('aria-disabled')
      expect(valuedBtn.getAttribute('aria-label')).not.toContain(subsumedTitle)
      expect(
        screen.queryByRole('button', {
          name: t('agendaFilter.subsumedInfoLabel', { label: 'Effort = high' }),
        }),
      ).not.toBeInTheDocument()

      const pill = valuedBtn.closest('[data-slot="filter-pill"]') as HTMLElement
      expect(pill.className).not.toContain('opacity-50')
    })

    it('keeps a subsumed valued chip removable', async () => {
      const user = userEvent.setup()
      const onFiltersChange = vi.fn()
      const filters: AgendaFilter[] = [
        { dimension: 'property', values: ['project'] },
        { dimension: 'property', values: ['project:alpha'] },
      ]
      renderBuilder({ filters, onFiltersChange })

      await user.click(
        screen.getByLabelText(t('agendaFilter.removeFilterLabel', { label: 'Project = alpha' })),
      )

      expect(onFiltersChange).toHaveBeenCalledWith([
        expect.objectContaining({ dimension: 'property', values: ['project'] }),
      ])
    })

    it('has no a11y violations with a subsumed valued chip', async () => {
      const { container } = renderBuilder({
        filters: [
          { dimension: 'property', values: ['project'] },
          { dimension: 'property', values: ['project:alpha'] },
        ],
      })
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // -----------------------------------------------------------------------
  // Error paths
  // -----------------------------------------------------------------------

  it('tag search gracefully handles list_all_tags_in_space failure', async () => {
    stubInvoke({
      list_all_tags_in_space: () => Promise.reject(new Error('backend unavailable')),
    })

    const user = userEvent.setup()
    renderBuilder()

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    await user.click(screen.getByText(t('agendaFilter.tag')))

    // No results on error: the empty state, and nothing to apply.
    expect(await screen.findByText(t('search.noTagsFound'))).toBeInTheDocument()
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
  })

  // -----------------------------------------------------------------------
  // Clear all filters button
  // -----------------------------------------------------------------------
  it('does not show clear-all button when no filters are active', () => {
    renderBuilder()
    expect(screen.queryByRole('button', { name: 'Clear all' })).not.toBeInTheDocument()
  })

  it('shows clear-all button when filters are active', () => {
    const filters: AgendaFilter[] = [{ dimension: 'status', values: ['TODO'] }]
    renderBuilder({ filters })
    expect(screen.getByRole('button', { name: 'Clear all' })).toBeInTheDocument()
  })

  it('clears all filters when clear-all is clicked', async () => {
    const user = userEvent.setup()
    const onFiltersChange = vi.fn()
    const filters: AgendaFilter[] = [
      { dimension: 'status', values: ['TODO'] },
      { dimension: 'priority', values: ['1'] },
    ]
    renderBuilder({ filters, onFiltersChange })

    await user.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(onFiltersChange).toHaveBeenCalledWith([])
  })

  it('property picker gracefully handles list_property_keys failure', async () => {
    stubInvoke({
      list_property_keys: () => Promise.reject(new Error('backend unavailable')),
    })

    const user = userEvent.setup()
    renderBuilder()

    await user.click(screen.getByRole('button', { name: 'Add filter' }))
    await user.click(screen.getByText(t('agendaFilter.property')))

    // Wait for the rejected promise to settle and the picker to render
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('list_property_keys', {
        scope: { kind: 'active', space_id: 'SPACE_TEST' },
      })
    })

    expect(screen.getByLabelText(t('agendaFilter.propertyKey'))).toBeDisabled()
  })
})
