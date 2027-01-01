/**
 * Tests for NotificationsTab — the Tasks & reminders tab (reminders
 * #4554).
 *
 * The backend is a mocked `commands` pair over an in-memory settings store,
 * so every assertion is on what the store HOLDS after an interaction, never
 * on the call shape.
 *
 * Validates:
 *  - Renders from the loaded settings (off / 09:00 by default): the time
 *    input is disabled while reminders are off; the test button is not.
 *  - Toggling the switch persists `enabled` through `setReminderSettings`
 *    and enables the time input.
 *  - A whole `HH:MM` time persists; an incomplete value does not.
 *  - A rejected save toasts and rolls the UI back to the stored value.
 *  - A rejected load toasts and keeps the defaults.
 *  - "Request permission" / "Send test notification" behave as before.
 *  - The line about closing shows while reminders are on and closing quits.
 *  - `axe(container)` a11y audit returns zero violations.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { NotificationsTab } from '@/components/settings/NotificationsTab'
import { i18n, t } from '@/lib/i18n'
import { setLocale } from '@/lib/i18n/set-locale'
import { logger } from '@/lib/logger'
import { ensureNotificationPermission } from '@/lib/platform/notifications'
import { queryClient } from '@/lib/query-client'
import { saveBeforeExit } from '@/lib/unanswered-writes'

vi.mock('@/lib/platform/notifications', () => ({
  ensureNotificationPermission: vi.fn(),
}))

const { mockIsAndroid, mockIsMobile } = vi.hoisted(() => ({
  mockIsAndroid: vi.fn(() => false),
  mockIsMobile: vi.fn(() => false),
}))
vi.mock('@/lib/platform', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isAndroid: mockIsAndroid,
  isMobilePlatform: mockIsMobile,
}))

interface Settings {
  enabled: boolean
  time: string
}

const mockNotifyTask = vi.fn()
const mockGetSettings = vi.fn()
const mockSetSettings = vi.fn()
const mockSetKeepRunning = vi.fn()
vi.mock('@/lib/bindings', () => ({
  commands: {
    notifyTask: (...args: unknown[]) => mockNotifyTask(...args),
    getReminderSettings: (...args: unknown[]) => mockGetSettings(...args),
    setReminderSettings: (...args: unknown[]) => mockSetSettings(...args),
    getKeepRunning: async () => ({ status: 'ok', data: keepRunning }),
    setKeepRunning: (enabled: boolean) => mockSetKeepRunning(enabled),
  },
}))

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}))

/** Wrap a value in the `Result`-shaped IPC envelope `commands.*` returns. */
const ok = <T,>(data: T) => ({ status: 'ok' as const, data })

const mockEnsure = vi.mocked(ensureNotificationPermission)
const mockNotify = mockNotifyTask

/** The in-memory `app_settings` the mocked commands read and write. */
let stored: Settings
/** The stored *Keep running when I close the window* switch. */
let keepRunning: boolean

beforeEach(() => {
  vi.clearAllMocks()
  mockIsMobile.mockReturnValue(false)
  queryClient.clear()
  stored = { enabled: false, time: '09:00' }
  keepRunning = false
  mockSetKeepRunning.mockImplementation(async (enabled: boolean) => {
    keepRunning = enabled
    return ok(null)
  })
  mockEnsure.mockResolvedValue(true)
  mockNotify.mockResolvedValue(ok(null))
  mockGetSettings.mockImplementation(() => Promise.resolve(ok({ ...stored })))
  mockSetSettings.mockImplementation((next: Settings) => {
    stored = { ...next }
    return Promise.resolve(ok(null))
  })
})

afterEach(async () => {
  vi.clearAllMocks()
  // i18next is a singleton shared by every suite in this worker.
  await act(async () => {
    await i18n.changeLanguage('en')
  })
})

/** Waits for the loaded settings to be applied, not just requested: the switch takes no press before then. */
async function renderLoaded() {
  const result = render(<NotificationsTab />)
  await waitFor(() => {
    expect(mockGetSettings).toHaveBeenCalledTimes(1)
  })
  await act(async () => {
    await mockGetSettings.mock.results[0]?.value
  })
  return result
}

describe('NotificationsTab', () => {
  it('renders with reminders off by default; time input disabled', async () => {
    await renderLoaded()
    const toggle = screen.getByTestId('notifications-enabled-switch')
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByTestId('notifications-reminder-time')).toBeDisabled()
    expect(screen.getByTestId('notifications-reminder-time')).toHaveValue('09:00')
    // A desktop grants it without asking.
    expect(screen.queryByTestId('notifications-request-permission-button')).not.toBeInTheDocument()
    expect(screen.queryByText(t('notifications.permissionDescription'))).not.toBeInTheDocument()
  })

  it('names the tab once: no panel title repeats the tab label', async () => {
    await renderLoaded()
    expect(screen.queryByText(t('settings.tabNotifications'))).not.toBeInTheDocument()
    expect(screen.getByText(t('notifications.description'))).toBeInTheDocument()
  })

  it('labels the reminder time by its row and describes it with the help text', async () => {
    await renderLoaded()
    const input = screen.getByLabelText(t('notifications.reminderTimeLabel'))
    expect(input).toBe(screen.getByTestId('notifications-reminder-time'))
    expect(input).toHaveAccessibleDescription(t('notifications.reminderTimeDescription'))
  })

  it.each([
    ['desktop', false, /while Agaric runs on this device/],
    ['Android', true, /even while Agaric is closed/],
  ])(
    'says on %s when a reminder comes, and how late Android may be behind its ⓘ',
    async (_name, android, text) => {
      mockIsAndroid.mockReturnValue(android)
      const user = userEvent.setup()
      render(<NotificationsTab />)
      expect(await screen.findByRole('switch')).toHaveAccessibleDescription(text)
      const more = screen.queryByRole('button', { name: /Remind me about due tasks/ })
      if (android) {
        await user.click(more as HTMLElement)
        expect(await screen.findByText(/up to an hour late/)).toBeVisible()
      } else {
        expect(more).toBeNull()
      }
      mockIsAndroid.mockReturnValue(false)
    },
  )

  it('checks notifications from a row like the others', async () => {
    await renderLoaded()
    const row = screen
      .getByText(t('notifications.permissionLabel'))
      .closest<HTMLElement>('[data-slot="setting-row"]') as HTMLElement
    expect(within(row).getByTestId('notifications-send-test-button')).toBeInTheDocument()
  })

  it('toggling persists the switch and enables the time input', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(screen.getByTestId('notifications-enabled-switch'))
    await waitFor(() => {
      expect(stored).toEqual({ enabled: true, time: '09:00' })
    })
    expect(screen.getByTestId('notifications-reminder-time')).toBeEnabled()
  })

  it('hydrates the switch and time from the stored settings', async () => {
    stored = { enabled: true, time: '18:30' }
    await renderLoaded()
    await waitFor(() => {
      expect(screen.getByTestId('notifications-enabled-switch')).toHaveAttribute(
        'aria-checked',
        'true',
      )
    })
    expect(screen.getByTestId('notifications-reminder-time')).toHaveValue('18:30')
    expect(screen.getByTestId('notifications-send-test-button')).toBeEnabled()
  })

  it('a press before the stored settings have loaded changes nothing; one after keeps the stored time', async () => {
    stored = { enabled: false, time: '18:30' }
    let answer: (() => void) | undefined
    mockGetSettings.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () => resolve(ok({ enabled: false, time: '18:30' }))
        }),
    )
    const user = userEvent.setup()
    render(<NotificationsTab />)
    const toggle = screen.getByTestId('notifications-enabled-switch')

    await user.click(toggle)
    expect(stored).toEqual({ enabled: false, time: '18:30' })

    await act(async () => answer?.())
    await user.click(toggle)
    expect(stored).toEqual({ enabled: true, time: '18:30' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
  })

  it('a time persists once it is left; an emptied field does not', async () => {
    stored = { enabled: true, time: '09:00' }
    await renderLoaded()
    const input = screen.getByTestId('notifications-reminder-time')
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    expect(input).toHaveValue('09:00')
    fireEvent.change(input, { target: { value: '0715' } })
    expect(mockSetSettings).not.toHaveBeenCalled()
    fireEvent.blur(input)
    await waitFor(() => {
      expect(stored).toEqual({ enabled: true, time: '07:15' })
    })
    expect(input).toHaveValue('07:15')
    // Left again as it is: nothing to save.
    fireEvent.blur(input)
    expect(mockSetSettings).toHaveBeenCalledOnce()
  })

  it('the end of the app takes a time still being typed, and waits for its save', async () => {
    stored = { enabled: true, time: '09:00' }
    await renderLoaded()
    const input = screen.getByTestId('notifications-reminder-time')
    input.focus()
    fireEvent.change(input, { target: { value: '0815' } })
    await act(() => saveBeforeExit())
    expect(stored).toEqual({ enabled: true, time: '08:15' })
  })

  it('a rejected save toasts and rolls the switch back', async () => {
    const user = userEvent.setup()
    mockSetSettings.mockRejectedValue(new Error('ipc failed'))
    await renderLoaded()
    await user.click(screen.getByTestId('notifications-enabled-switch'))
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalled()
    })
    expect(stored.enabled).toBe(false)
    expect(screen.getByTestId('notifications-enabled-switch')).toHaveAttribute(
      'aria-checked',
      'false',
    )
  })

  it('a failed load says so with Retry, and saves no guess over what is stored', async () => {
    stored = { enabled: true, time: '18:30' }
    mockGetSettings.mockRejectedValueOnce(new Error('ipc failed'))
    const user = userEvent.setup()
    render(<NotificationsTab />)

    expect(await screen.findByText(t('notifications.settingsLoadFailed'))).toBeInTheDocument()
    expect(screen.getByTestId('notifications-enabled-switch')).toBeDisabled()
    expect(screen.getByTestId('notifications-reminder-time')).toBeDisabled()
    expect(toast.error).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: t('action.retry') }))
    await waitFor(() =>
      expect(screen.getByTestId('notifications-reminder-time')).toHaveValue('18:30'),
    )
    expect(screen.getByTestId('notifications-enabled-switch')).toBeEnabled()
    expect(screen.queryByText(t('notifications.settingsLoadFailed'))).toBeNull()
    expect(stored).toEqual({ enabled: true, time: '18:30' })
  })

  it.each([
    ['asks for the permission, and says what for, on a phone', true],
    ['does neither on a desktop, which grants it unasked', false],
  ])('%s', async (_what, mobile) => {
    mockIsMobile.mockReturnValue(mobile)
    await renderLoaded()
    expect(screen.queryAllByText(t('notifications.permissionDescription'))).toHaveLength(+mobile)
    expect(screen.queryAllByTestId('notifications-request-permission-button')).toHaveLength(+mobile)
  })

  it.each([
    ['says nothing more when it is granted', true],
    ['says so when it is refused, and keeps the switch on', false],
  ])('turning reminders on asks a phone for the permission, and %s', async (_what, granted) => {
    mockIsMobile.mockReturnValue(true)
    mockEnsure.mockResolvedValue(granted)
    const user = userEvent.setup()
    await renderLoaded()
    const toggle = screen.getByTestId('notifications-enabled-switch')

    await user.click(toggle)
    await waitFor(() => expect(mockEnsure).toHaveBeenCalledOnce())
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(+!granted))
    expect(toast.success).not.toHaveBeenCalled()
    expect(stored.enabled).toBe(true)
    expect(toggle).toBeChecked()

    await user.click(toggle)
    await waitFor(() => expect(stored.enabled).toBe(false))
    expect(mockEnsure).toHaveBeenCalledOnce()
  })

  it('turning reminders on asks a desktop for nothing', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(screen.getByTestId('notifications-enabled-switch'))
    await waitFor(() => expect(stored.enabled).toBe(true))
    expect(mockEnsure).not.toHaveBeenCalled()
  })

  it('request permission: success toasts on grant', async () => {
    mockIsMobile.mockReturnValue(true)
    const user = userEvent.setup()
    mockEnsure.mockResolvedValue(true)
    await renderLoaded()
    await user.click(screen.getByTestId('notifications-request-permission-button'))
    await waitFor(() => {
      expect(mockEnsure).toHaveBeenCalledTimes(1)
      expect(toast.success).toHaveBeenCalled()
    })
  })

  it('request permission: error toasts on denial', async () => {
    mockIsMobile.mockReturnValue(true)
    const user = userEvent.setup()
    mockEnsure.mockResolvedValue(false)
    await renderLoaded()
    await user.click(screen.getByTestId('notifications-request-permission-button'))
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalled()
    })
  })

  it('request permission: error toasts when the call throws', async () => {
    mockIsMobile.mockReturnValue(true)
    const user = userEvent.setup()
    mockEnsure.mockRejectedValue(new Error('boom'))
    await renderLoaded()
    await user.click(screen.getByTestId('notifications-request-permission-button'))
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalled()
    })
  })

  it('send test: ensures permission then fires notifyTask', async () => {
    const user = userEvent.setup()
    stored = { enabled: true, time: '09:00' }
    await renderLoaded()
    await waitFor(() => {
      expect(screen.getByTestId('notifications-send-test-button')).toBeEnabled()
    })
    await user.click(screen.getByTestId('notifications-send-test-button'))
    await waitFor(() => {
      expect(mockEnsure).toHaveBeenCalled()
      expect(mockNotify).toHaveBeenCalledTimes(1)
      expect(toast.success).toHaveBeenCalledWith(t('notifications.testSent'))
    })
    // On Android the test posts to the reminder channel, so it must carry the
    // channel's translated name or it renames the channel back to English.
    expect(mockNotify.mock.calls[0]?.[0]).toEqual({
      title: t('notifications.testTitle'),
      body: t('notifications.testBody'),
      channelName: t('notifications.reminderChannelName'),
    })
  })

  it('send test: works with reminders off, since it checks the OS path', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    expect(screen.getByTestId('notifications-enabled-switch')).toHaveAttribute(
      'aria-checked',
      'false',
    )
    await user.click(screen.getByTestId('notifications-send-test-button'))
    await waitFor(() => {
      expect(mockNotify).toHaveBeenCalledTimes(1)
      expect(toast.success).toHaveBeenCalledWith(t('notifications.testSent'))
    })
  })

  it('send test: speaks the language switched to after the tab opened', async () => {
    const user = userEvent.setup()
    stored = { enabled: true, time: '09:00' }
    await renderLoaded()
    const button = await screen.findByTestId('notifications-send-test-button')
    await waitFor(() => expect(button).toBeEnabled())

    await act(async () => {
      await setLocale('es')
    })
    await user.click(button)

    await waitFor(() => expect(mockNotify).toHaveBeenCalledTimes(1))
    expect(mockNotify.mock.calls[0]?.[0]).toMatchObject({
      title: 'Notificación de prueba de Agaric',
      channelName: 'Recordatorios',
    })
  })

  it('send test: the button is busy while the notification is sent, and free again after', async () => {
    const user = userEvent.setup()
    stored = { enabled: true, time: '09:00' }
    let answer: (value: unknown) => void = () => {}
    mockNotify.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await renderLoaded()
    const button = await screen.findByTestId('notifications-send-test-button')
    await waitFor(() => expect(button).toBeEnabled())

    await user.click(button)
    await waitFor(() => expect(mockNotify).toHaveBeenCalledTimes(1))
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')

    answer(ok(null))
    await waitFor(() => expect(button).toBeEnabled())
    expect(button).toHaveAttribute('aria-busy', 'false')
  })

  it('send test: skips notifyTask and toasts when permission denied', async () => {
    const user = userEvent.setup()
    stored = { enabled: true, time: '09:00' }
    mockEnsure.mockResolvedValue(false)
    await renderLoaded()
    await waitFor(() => {
      expect(screen.getByTestId('notifications-send-test-button')).toBeEnabled()
    })
    await user.click(screen.getByTestId('notifications-send-test-button'))
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(t('notifications.permissionDenied'))
    })
    expect(mockNotify).not.toHaveBeenCalled()
  })

  it('send test: toasts when notifyTask rejects', async () => {
    const user = userEvent.setup()
    stored = { enabled: true, time: '09:00' }
    const failure = new Error('ipc failed')
    mockNotify.mockRejectedValue(failure)
    const warn = vi.spyOn(logger, 'warn')
    await renderLoaded()
    await waitFor(() => {
      expect(screen.getByTestId('notifications-send-test-button')).toBeEnabled()
    })
    await user.click(screen.getByTestId('notifications-send-test-button'))
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(t('notifications.testFailed'))
    })
    expect(warn).toHaveBeenCalledWith(
      'NotificationsTab',
      'test notification failed',
      undefined,
      failure,
    )
  })

  it('has no a11y violations', async () => {
    const { container } = await renderLoaded()
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('NotificationsTab: what closing the window does', () => {
  const line = () => screen.queryByText(t('notifications.stopOnClose'))

  /** The keep-running answer has arrived too, so a missing line is a decision. */
  async function renderAnswered() {
    const result = await renderLoaded()
    await waitFor(() => expect(queryClient.getQueryData(['keepRunning'])).toBe(keepRunning))
    return result
  }

  it('says nothing while reminders are off', async () => {
    await renderAnswered()
    expect(line()).not.toBeInTheDocument()
  })

  it('says nothing while Agaric keeps running', async () => {
    stored.enabled = true
    keepRunning = true
    await renderAnswered()
    expect(screen.getByTestId('notifications-enabled-switch')).toBeChecked()
    expect(line()).not.toBeInTheDocument()
  })

  it('says that reminders stop, and turns keep running on right there', async () => {
    stored.enabled = true
    const user = userEvent.setup()
    const { container } = await renderAnswered()
    expect(line()).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()

    await user.click(screen.getByRole('button', { name: t('notifications.keepRunning') }))

    await waitFor(() => expect(keepRunning).toBe(true))
    expect(line()).not.toBeInTheDocument()
    expect(screen.getByTestId('notifications-enabled-switch')).toHaveFocus()
  })
})
