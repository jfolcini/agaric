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

const device = vi.hoisted(() => ({ touch: false, narrow: false }))
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: () => device.touch }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => device.narrow }))

const DAY = 'Sun, Jun 15, 2025'
const held = new Map<string, number>()

beforeEach(() => {
  device.touch = false
  device.narrow = false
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
    device.touch = onPhone
    device.narrow = onPhone
  })

  it('moves between its two rows with the arrow keys', async () => {
    const user = userEvent.setup()
    await user.click(renderMenu())
    const bookmark = await screen.findByRole('menuitem', { name: t('journal.dayBookmark') })
    const trash = screen.getByRole('menuitem', { name: t('journal.dayMoveToTrash') })
    bookmark.focus()
    await user.keyboard('{ArrowDown}')
    expect(trash).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(bookmark).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(trash).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(bookmark).toHaveFocus()
  })

  it('bookmarks the day, then says that it can be undone', async () => {
    const user = userEvent.setup()
    const trigger = renderMenu()
    await user.click(trigger)
    const add = await screen.findByRole('menuitem', { name: t('journal.dayBookmark') })
    expect(add.querySelector('svg')).toHaveAttribute('fill', 'none')
    await user.click(add)
    await waitFor(() => expect([...held.keys()]).toEqual(['PAGE_1']))
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())

    await user.click(trigger)
    const remove = await screen.findByRole('menuitem', { name: t('journal.dayRemoveBookmark') })
    expect(remove.querySelector('svg')).toHaveAttribute('fill', 'currentColor')
    await user.click(remove)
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

it.each([
  ['a phone', true, true, 1],
  ['a narrow window', false, true, 0],
  ['a tablet', true, false, 0],
])(
  'DayMenu on %s closes without a pick and deletes nothing',
  async (_name, touch, narrow, sheets) => {
    device.touch = touch
    device.narrow = narrow
    const user = userEvent.setup()
    const onDeleteRequest = vi.fn()
    await user.click(renderMenu(onDeleteRequest))
    await screen.findByRole('menu')
    expect(document.querySelectorAll('[data-slot="sheet-content"]')).toHaveLength(sheets)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
    expect(onDeleteRequest).not.toHaveBeenCalled()
  },
)

it('DayMenu is off while its day is being deleted', () => {
  expect(renderMenu(vi.fn(), true)).toBeDisabled()
})
