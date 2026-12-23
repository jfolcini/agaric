/**
 * CR-MINOR — dedicated tests for `<SearchStateFilterForm>`.
 *
 * Previously covered only transitively via `FilterHelperPopover.test.tsx`.
 * The form builds a `state` / `not-state` `FilterToken` from the SEARCH
 * vocabulary (`STATE_VALUES`) and an include/exclude toggle.
 *
 * `@/components/ui/select` is globally mocked as a native `<select>` (see
 * `src/test-setup.ts`), so `userEvent.selectOptions` drives the value.
 *
 * Coverage:
 *  - renders the form, value control and Add button
 *  - selecting a value + Add emits a `state` token
 *  - toggling exclude + Add emits a `notState` token
 *  - axe(container) clean
 */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { STATE_FILTER_VALUES } from '@/components/filters/forms/stateVocabulary'
import { SearchStateFilterForm } from '@/components/search/filter-forms/SearchStateFilterForm'
import { t } from '@/lib/i18n'

function setup(): {
  onAddFilter: ReturnType<typeof vi.fn>
  container: HTMLElement
} {
  const onAddFilter = vi.fn()
  const { container } = render(<SearchStateFilterForm onAddFilter={onAddFilter} />)
  return { onAddFilter, container }
}

const valueSelect = (): HTMLElement =>
  screen.getByLabelText(t('search.filterHelper.stateValueLabel'))
const addButton = (): HTMLElement => screen.getByRole('button', { name: t('filters.add') })
const excludeRadio = (): HTMLElement =>
  screen.getByRole('radio', { name: t('search.filterHelper.exclude') })

describe('SearchStateFilterForm — render', () => {
  it('renders the form scaffold and controls', () => {
    setup()
    expect(screen.getByTestId('state-filter-form')).toBeInTheDocument()
    expect(valueSelect()).toBeInTheDocument()
    expect(addButton()).toBeInTheDocument()
    expect(
      screen.getByRole('radiogroup', { name: t('search.filterHelper.matchMode') }),
    ).toBeInTheDocument()
  })

  // This surface offers the SINGLE canonical state
  // vocabulary (`STATE_FILTER_VALUES`), now shared with the backlink Status
  // form. Proves no vocab drift after sourcing the value control from the
  // unified vocabulary.
  it('offers the unified state vocabulary', () => {
    setup()
    const options = screen.getAllByRole('option').map((o) => (o as HTMLOptionElement).value)
    expect(options).toEqual([...STATE_FILTER_VALUES])
    expect(options).toEqual(['TODO', 'DOING', 'DONE', 'CANCELLED', 'none'])
    // The dead `WAITING` option (never settable) is no longer offered.
    expect(options).not.toContain('WAITING')
    expect(options).toContain('CANCELLED')
    expect(options).toContain('none')
  })
})

describe('SearchStateFilterForm — interaction', () => {
  it('emits a `state` token for the selected value', async () => {
    const user = userEvent.setup()
    const { onAddFilter } = setup()
    await user.selectOptions(valueSelect(), 'DONE')
    await user.click(addButton())
    expect(onAddFilter).toHaveBeenCalledWith({ kind: 'state', value: 'DONE', span: [0, 0] })
  })

  it('emits a `notState` token when exclude is toggled', async () => {
    const user = userEvent.setup()
    const { onAddFilter } = setup()
    await user.selectOptions(valueSelect(), 'TODO')
    await user.click(excludeRadio())
    await user.click(addButton())
    expect(onAddFilter).toHaveBeenCalledWith({ kind: 'notState', value: 'TODO', span: [0, 0] })
  })

  it('defaults to the first STATE_VALUES entry when nothing is changed', async () => {
    const user = userEvent.setup()
    const { onAddFilter } = setup()
    await user.click(addButton())
    expect(onAddFilter).toHaveBeenCalledWith({ kind: 'state', value: 'TODO', span: [0, 0] })
  })
})

describe('SearchStateFilterForm — a11y', () => {
  it('has no axe violations', async () => {
    const { container } = setup()
    expect(await axe(container as any)).toHaveNoViolations()
  })
})
