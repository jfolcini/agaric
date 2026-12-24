/** CreatedForm: the days it takes, and how one is taken back. */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { typeDate } from '@/__tests__/helpers/date-field'
import { CreatedForm } from '@/components/filters/forms/CreatedForm'
import { t } from '@/lib/i18n'

const field = (which: 'After' | 'Before') =>
  screen.getByRole('button', { name: t(`pageBrowser.filter.created${which}Label`) })

it('offers Clear for a day it holds, which takes it back', async () => {
  const user = userEvent.setup()
  const onAdd = vi.fn()
  const { container } = render(<CreatedForm onAdd={onAdd} />)
  const add = screen.getByRole('button', { name: 'Add' })
  expect(add).toBeDisabled()

  await user.click(field('After'))
  await screen.findByTestId('date-editor')
  expect(screen.queryByRole('button', { name: t('dateChip.clear') })).toBeNull()
  await user.keyboard('{Escape}')

  await typeDate(user, field('After'), '2026-05-12')
  await typeDate(user, field('Before'), '2026-05-20')
  await user.click(field('After'))
  await user.click(await screen.findByRole('button', { name: t('dateChip.clear') }))
  expect(field('After')).toHaveAccessibleDescription(t('taskRow.menuPickDate'))
  await user.click(add)
  expect(onAdd.mock.calls).toEqual([[null, '2026-05-20']])
  expect(await axe(container)).toHaveNoViolations()
})
