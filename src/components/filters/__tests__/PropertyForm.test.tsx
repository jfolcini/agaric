/** The property filter's form, on a filter it did not write itself. */

import { invoke } from '@tauri-apps/api/core'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { stubInvoke } from '@/__tests__/helpers/invoke'
import { PropertyForm } from '@/components/filters/forms/PropertyForm'
import { queryClient } from '@/lib/query-client'
import { useSpaceStore } from '@/stores/space'

beforeEach(() => {
  queryClient.clear()
  useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
  stubInvoke(vi.mocked(invoke), {
    list_property_defs: () => ({ items: [], next_cursor: null, has_more: false, total_count: 0 }),
    list_property_keys: () => ['note'],
  })
})

it('saves a value with spaces around it as it was, and trims one that was typed', async () => {
  const user = userEvent.setup()
  const onAdd = vi.fn()
  const { container } = render(
    <PropertyForm
      initial={{ key: 'note', predicate: { type: 'Eq', value: { type: 'Text', value: ' abc ' } } }}
      onAdd={onAdd}
    />,
  )
  const save = screen.getByRole('button', { name: 'Save' })

  await user.click(save)
  expect(onAdd).toHaveBeenLastCalledWith('note', {
    type: 'Eq',
    value: { type: 'Text', value: ' abc ' },
  })

  await user.type(await screen.findByRole('textbox', { name: 'Value' }), 'd ')
  await user.click(save)
  expect(onAdd).toHaveBeenLastCalledWith('note', {
    type: 'Eq',
    value: { type: 'Text', value: 'abc d' },
  })
  expect(await axe(container)).toHaveNoViolations()
})
