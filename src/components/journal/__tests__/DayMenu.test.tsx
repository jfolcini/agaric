/** Tests for DayMenu: the bookmark it toggles, the delete it asks its host for, and its phone sheet. */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { bookmarkInvokeHandlers } from '@/__tests__/helpers/bookmarks'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { DayMenu } from '@/components/journal/DayMenu'
import { t } from '@/lib/i18n'
import { useSpaceStore } from '@/stores/space'

const phone = vi.hoisted(() => ({ on: false }))
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => phone.on }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => phone.on }))

const DAY = 'Sun, Jun 15, 2025'
const held = new Map<string, number>()

beforeEach(() => {
  phone.on = false
  held.clear()
  vi.mocked(invoke).mockImplementation(mockInvokeCommands(bookmarkInvokeHandlers(held)))
  useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
})

function renderMenu(onDeleteRequest = vi.fn(), deleting = false) {
  render(
    <DayMenu
      pageId="PAGE_1"
      displayDate={DAY}
      deleting={deleting}
      onDeleteRequest={onDeleteRequest}
    />,
  )
  return screen.getByRole('button', { name: t('journal.dayActions', { date: DAY }) })
}

describe.each([
  ['a dropdown', false],
  ['a phone’s sheet', true],
])('DayMenu as %s', (_name, onPhone) => {
  beforeEach(() => {
    phone.on = onPhone
  })

  it('bookmarks the day, then says that it can be undone', async () => {
    const user = userEvent.setup()
    const trigger = renderMenu()
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitem', { name: t('journal.dayBookmark') }))
    await waitFor(() => expect([...held.keys()]).toEqual(['PAGE_1']))
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())

    await user.click(trigger)
    await user.click(await screen.findByRole('menuitem', { name: t('journal.dayRemoveBookmark') }))
    await waitFor(() => expect(held.size).toBe(0))
  })

  it('asks for the delete once closed, with the focus back on the ⋮', async () => {
    const user = userEvent.setup()
    const onDeleteRequest = vi.fn()
    const trigger = renderMenu(onDeleteRequest)
    await user.click(trigger)
    expect(await axe(document.body, { rules: { region: { enabled: false } } })).toHaveNoViolations()
    await user.click(await screen.findByRole('menuitem', { name: t('journal.dayMoveToTrash') }))
    await waitFor(() => expect(onDeleteRequest).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(trigger).toHaveFocus())

    // Closing it again without a pick asks for nothing.
    await user.click(trigger)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
    expect(onDeleteRequest).toHaveBeenCalledTimes(1)
  })
})

it('DayMenu is off while its day is being deleted', () => {
  expect(renderMenu(vi.fn(), true)).toBeDisabled()
})
