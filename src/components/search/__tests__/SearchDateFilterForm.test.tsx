/**
 * CR-MINOR — dedicated tests for `<SearchDateFilterForm>`.
 *
 * Previously covered only transitively via `FilterHelperPopover.test.tsx`.
 * The form builds a `due` / `scheduled` / `edited` `FilterToken` (no not- variant) in
 * one of these shapes:
 *  - named bucket → `{ value: { kind: 'named', name }, raw: name }`
 *  - days, `edited` only → `{ value, raw: '7d' }`
 *  - comparison   → `{ value: { kind: 'op', op, date }, raw: `${op}${date}` }`
 *
 * The emitted `raw` mirrors the parser/serialiser canonical form exactly.
 *
 * `@/components/ui/select` is globally mocked as a native `<select>` (see
 * `src/test-setup.ts`), so `userEvent.selectOptions` drives the selects.
 *
 * Coverage:
 *  - renders with the kind-specific category label + bucket default
 *  - bucket shape + Add emits a `named` token (both `due` and `scheduled`)
 *  - op shape: Add disabled until a date is entered, then emits an `op` token
 *  - Back fires onBack
 *  - axe(container) clean in both shapes
 */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  SearchDateFilterForm,
  type SearchDateFilterFormProps,
} from '@/components/search/filter-forms/SearchDateFilterForm'
import { t } from '@/lib/i18n'
import { recognise as parse, ensureRegistered } from '@/lib/search-query'

ensureRegistered()

function setup(kind: SearchDateFilterFormProps['kind'] = 'due'): {
  onAddFilter: ReturnType<typeof vi.fn>
  onBack: ReturnType<typeof vi.fn>
  container: HTMLElement
} {
  const onAddFilter = vi.fn()
  const onBack = vi.fn()
  const { container } = render(
    <SearchDateFilterForm kind={kind} onAddFilter={onAddFilter} onBack={onBack} />,
  )
  return { onAddFilter, onBack, container }
}

const shapeSelect = (): HTMLElement =>
  screen.getByLabelText(t('search.filterHelper.dateShapeLabel'))
const bucketSelect = (): HTMLElement =>
  screen.getByLabelText(t('search.filterHelper.dateBucketLabel'))
const opSelect = (): HTMLElement => screen.getByLabelText(t('search.filterHelper.dateOpLabel'))
const dateInput = (): HTMLElement => screen.getByLabelText(t('search.filterHelper.dateValueLabel'))
const addButton = (): HTMLElement =>
  screen.getByRole('button', { name: t('search.filterHelper.add') })
const backButton = (): HTMLElement =>
  screen.getByRole('button', { name: t('search.filterHelper.back') })

describe('SearchDateFilterForm — render', () => {
  it('renders the `due` category label and bucket shape by default', () => {
    setup('due')
    expect(screen.getByTestId('date-filter-form')).toBeInTheDocument()
    expect(screen.getByText(t('search.filterCategory.due'))).toBeInTheDocument()
    expect(shapeSelect()).toBeInTheDocument()
    expect(bucketSelect()).toBeInTheDocument()
    expect(addButton()).toBeEnabled()
  })

  it('renders the `scheduled` category label when kind is scheduled', () => {
    setup('scheduled')
    expect(screen.getByText(t('search.filterCategory.scheduled'))).toBeInTheDocument()
  })
})

describe('SearchDateFilterForm — bucket shape', () => {
  it('emits a `due` named-bucket token for the selected bucket', async () => {
    const user = userEvent.setup()
    const { onAddFilter } = setup('due')
    await user.selectOptions(bucketSelect(), 'overdue')
    await user.click(addButton())
    expect(onAddFilter).toHaveBeenCalledWith({
      kind: 'due',
      value: { kind: 'named', name: 'overdue' },
      raw: 'overdue',
      span: [0, 0],
    })
  })

  it('emits a `scheduled` named-bucket token defaulting to `today`', async () => {
    const user = userEvent.setup()
    const { onAddFilter } = setup('scheduled')
    await user.click(addButton())
    expect(onAddFilter).toHaveBeenCalledWith({
      kind: 'scheduled',
      value: { kind: 'named', name: 'today' },
      raw: 'today',
      span: [0, 0],
    })
  })
})

describe('SearchDateFilterForm — op shape', () => {
  it('disables Add until a date is entered', async () => {
    const user = userEvent.setup()
    setup('due')
    await user.selectOptions(shapeSelect(), 'op')
    expect(addButton()).toBeDisabled()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('emits an `op` token once an operator and date are chosen', async () => {
    const user = userEvent.setup()
    const { onAddFilter } = setup('scheduled')
    await user.selectOptions(shapeSelect(), 'op')
    await user.selectOptions(opSelect(), '>=')
    await user.type(dateInput(), '2026-01-01')
    expect(addButton()).toBeEnabled()
    await user.click(addButton())
    expect(onAddFilter).toHaveBeenCalledWith({
      kind: 'scheduled',
      value: { kind: 'op', op: '>=', date: '2026-01-01' },
      raw: '>=2026-01-01',
      span: [0, 0],
    })
  })
})

describe('SearchDateFilterForm — edited', () => {
  const daysInput = (): HTMLElement =>
    screen.getByLabelText(t('search.filterHelper.daysValueLabel'))

  it('shows the fields of the chosen shape alone', async () => {
    const user = userEvent.setup()
    setup('edited')
    const shown = () =>
      ['dateBucketLabel', 'daysValueLabel', 'dateOpLabel'].filter((key) =>
        screen.queryByLabelText(t(`search.filterHelper.${key}`)),
      )
    expect(shown()).toEqual(['dateBucketLabel'])
    await user.selectOptions(shapeSelect(), t('search.filterHelper.daysValueLabel'))
    expect(shown()).toEqual(['daysValueLabel'])
    expect(daysInput()).toHaveValue(7)
    await user.selectOptions(shapeSelect(), t('search.filterHelper.dateShapeOp'))
    expect(shown()).toEqual(['dateOpLabel'])
  })

  it('offers the four named windows, and emits the one chosen', async () => {
    const user = userEvent.setup()
    const { onAddFilter } = setup('edited')
    expect(screen.getByText(t('search.filterCategory.lastEdited'))).toBeInTheDocument()
    expect([...bucketSelect().querySelectorAll('option')].map((o) => o.value)).toEqual([
      'today',
      'this-week',
      'this-month',
      'older',
    ])
    await user.selectOptions(bucketSelect(), 'older')
    await user.click(addButton())
    expect(onAddFilter).toHaveBeenCalledWith(parse('edited:older', [0, 0]))
  })

  it('emits a number of days, and refuses one that is not', async () => {
    const user = userEvent.setup()
    const { onAddFilter, container } = setup('edited')
    await user.selectOptions(shapeSelect(), 'days')
    await user.clear(daysInput())
    expect(addButton()).toBeDisabled()
    expect(screen.queryByRole('alert')).toBeNull()
    await user.type(daysInput(), '0')
    expect(addButton()).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent(t('search.filterHelper.daysInvalid'))
    expect(daysInput()).toHaveAttribute('aria-invalid', 'true')
    expect(daysInput()).toHaveAccessibleDescription(t('search.filterHelper.daysInvalid'))
    expect(await axe(container as any)).toHaveNoViolations()
    await user.clear(daysInput())
    await user.type(daysInput(), '14')
    expect(screen.queryByRole('alert')).toBeNull()
    await user.click(addButton())
    expect(onAddFilter).toHaveBeenCalledWith(parse('edited:14d', [0, 0]))
  })

  it('emits a date with its comparison', async () => {
    const user = userEvent.setup()
    const { onAddFilter } = setup('edited')
    await user.selectOptions(shapeSelect(), 'op')
    expect(addButton()).toBeDisabled()
    await user.selectOptions(opSelect(), '<')
    await user.type(dateInput(), '2026-01-01')
    await user.click(addButton())
    expect(onAddFilter).toHaveBeenCalledWith(parse('edited:<2026-01-01', [0, 0]))
  })

  it('leaves the days shape out of a due date', () => {
    setup('due')
    expect([...shapeSelect().querySelectorAll('option')].map((o) => o.value)).toEqual([
      'bucket',
      'op',
    ])
  })
})

describe('SearchDateFilterForm — Back', () => {
  it('calls onBack without emitting a token', async () => {
    const user = userEvent.setup()
    const { onBack, onAddFilter } = setup('due')
    await user.click(backButton())
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(onAddFilter).not.toHaveBeenCalled()
  })
})

describe('SearchDateFilterForm — a11y', () => {
  it('has no axe violations in bucket shape', async () => {
    const { container } = setup('due')
    expect(await axe(container as any)).toHaveNoViolations()
  })

  it('has no axe violations in op shape', async () => {
    const user = userEvent.setup()
    const { container } = setup('scheduled')
    await user.selectOptions(shapeSelect(), 'op')
    expect(await axe(container as any)).toHaveNoViolations()
  })
})
