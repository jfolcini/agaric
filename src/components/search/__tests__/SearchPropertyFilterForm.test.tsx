/**
 * Tests for `<SearchPropertyFilterForm>`: the property is picked, the value
 * typed. A value with a `"` in it would not survive the query's text, so the
 * form refuses it; every other value does.
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { propertyHandlers } from '@/__tests__/helpers/properties'
import { SearchPropertyFilterForm } from '@/components/search/filter-forms/SearchPropertyFilterForm'
import { t } from '@/lib/i18n'
import { useSpaceStore } from '@/stores/space'

beforeEach(() => {
  useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands(
      propertyHandlers({ area: 'text', eq: 'text', note: 'text', status: 'text' }),
    ),
  )
})

function setup(): { onAddFilter: ReturnType<typeof vi.fn>; container: HTMLElement } {
  const onAddFilter = vi.fn()
  const { container } = render(<SearchPropertyFilterForm onAddFilter={onAddFilter} />)
  return { onAddFilter, container }
}

const pickKey = async (user: ReturnType<typeof userEvent.setup>, key: string): Promise<void> => {
  await screen.findByRole('option', { name: key })
  await user.selectOptions(screen.getByLabelText(t('search.filterHelper.propKeyLabel')), key)
}
const valueInput = (): HTMLElement => screen.getByLabelText(t('search.filterHelper.propValueLabel'))
const addButton = (): HTMLElement => screen.getByRole('button', { name: t('filters.add') })

describe('SearchPropertyFilterForm — adding a token', () => {
  it('accepts a value containing whitespace (#152) — serialiser wraps it in quotes', async () => {
    const user = userEvent.setup()
    const { onAddFilter } = setup()
    await pickKey(user, 'status')
    await user.type(valueInput(), 'in progress')
    expect(addButton()).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.click(addButton())
    expect(onAddFilter).toHaveBeenCalledWith({
      kind: 'prop',
      key: 'status',
      value: 'in progress',
      span: [0, 0],
    })
  })

  it('rejects a value containing `"` — Add disabled + inline error (#152)', async () => {
    const user = userEvent.setup()
    const { onAddFilter } = setup()
    await pickKey(user, 'note')
    await user.type(valueInput(), 'a"b')
    expect(addButton()).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent(t('search.filterHelper.propValueInvalid'))
    expect(valueInput()).toHaveAttribute('aria-invalid', 'true')
    await user.click(addButton())
    expect(onAddFilter).not.toHaveBeenCalled()
  })

  it('enables Add for a valid key+value and emits the expected token', async () => {
    const user = userEvent.setup()
    const { onAddFilter } = setup()
    expect(addButton()).toBeDisabled()
    await pickKey(user, 'area')
    await user.type(valueInput(), 'work')
    expect(addButton()).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.click(addButton())
    expect(onAddFilter).toHaveBeenCalledWith({
      kind: 'prop',
      key: 'area',
      value: 'work',
      span: [0, 0],
    })
  })

  it('allows a `=` inside the value (parser splits on the first `=`)', async () => {
    const user = userEvent.setup()
    const { onAddFilter } = setup()
    await pickKey(user, 'eq')
    await user.type(valueInput(), 'a=b')
    expect(addButton()).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.click(addButton())
    expect(onAddFilter).toHaveBeenCalledWith({
      kind: 'prop',
      key: 'eq',
      value: 'a=b',
      span: [0, 0],
    })
  })

  it('has no axe violations', async () => {
    const { container } = setup()
    expect(await axe(container as any)).toHaveNoViolations()
  })
})
