/**
 * Tests for KeepRunningRow — *Keep running when I close the window*.
 *
 * The backend is a mocked `commands` pair over an in-memory switch that stores
 * off when the icon cannot be made, as `src-tauri/src/tray.rs` does.
 */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { KeepRunningRow } from '@/components/settings/KeepRunningRow'
import { t } from '@/lib/i18n'
import { notify } from '@/lib/notify'
import { isMobilePlatform } from '@/lib/platform'
import { queryClient } from '@/lib/query-client'

const mockGet = vi.fn()
const mockSet = vi.fn()
vi.mock('@/lib/bindings', () => ({
  commands: {
    getKeepRunning: () => mockGet(),
    setKeepRunning: (enabled: boolean) => mockSet(enabled),
  },
}))
vi.mock('@/lib/notify', () => ({ notify: { error: vi.fn() } }))
vi.mock('@/lib/platform', async (original) => ({
  ...(await original<typeof import('@/lib/platform')>()),
  isMobilePlatform: vi.fn(() => false),
}))

let stored: boolean
let iconFails: boolean

beforeEach(() => {
  vi.clearAllMocks()
  queryClient.clear()
  vi.mocked(isMobilePlatform).mockReturnValue(false)
  stored = false
  iconFails = false
  mockGet.mockImplementation(async () => ({ status: 'ok', data: stored }))
  mockSet.mockImplementation(async (enabled: boolean) => {
    stored = enabled && !iconFails
    return enabled && iconFails
      ? { status: 'error', error: { kind: 'invalid_operation', message: 'no session bus' } }
      : { status: 'ok', data: null }
  })
})

const findSwitch = () => screen.findByRole('switch', { name: t('settings.keepRunning.label') })

describe('KeepRunningRow', () => {
  it('is off at first, and stores on and off', async () => {
    const user = userEvent.setup()
    const { container } = render(<KeepRunningRow />)
    const toggle = await findSwitch()
    expect(toggle).not.toBeChecked()
    expect(toggle).toHaveAccessibleDescription(t('settings.keepRunning.description'))

    await user.click(toggle)
    await waitFor(() => expect(stored).toBe(true))
    expect(toggle).toBeChecked()
    expect(await axe(container)).toHaveNoViolations()

    await waitFor(() => expect(toggle).toBeEnabled())
    await user.click(toggle)
    await waitFor(() => expect(stored).toBe(false))
    expect(toggle).not.toBeChecked()
    expect(notify.error).not.toHaveBeenCalled()
  })

  it('goes back to off and says so when the icon cannot be made', async () => {
    iconFails = true
    const user = userEvent.setup()
    const { container } = render(<KeepRunningRow />)

    await user.click(await findSwitch())

    await waitFor(() =>
      expect(notify.error).toHaveBeenCalledExactlyOnceWith(t('settings.keepRunning.failed')),
    )
    expect(await findSwitch()).not.toBeChecked()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('cannot be pressed again before the icon is there', async () => {
    let finish = (_: unknown): void => {}
    mockSet.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const user = userEvent.setup()
    render(<KeepRunningRow />)
    const toggle = await findSwitch()

    await user.click(toggle)
    expect(toggle).toBeDisabled()

    finish({ status: 'ok', data: null })
    await waitFor(() => expect(toggle).toBeEnabled())
  })

  it('is not there on a phone', () => {
    vi.mocked(isMobilePlatform).mockReturnValue(true)
    const { container } = render(<KeepRunningRow />)
    expect(container).toBeEmptyDOMElement()
    expect(mockGet).not.toHaveBeenCalled()
  })
})
