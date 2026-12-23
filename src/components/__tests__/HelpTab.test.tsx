/**
 * Tests for HelpTab — Help / Updates panel.
 *
 * Validates:
 *  - The first row opens the reference, by its name for this device
 *  - The guides row opens their index in the browser
 *  - Report-a-bug button renders + fires onReportBugClick
 *  - Debug mode and the welcome tour follow it and persist
 *  - Updates card renders on desktop with the "Check for updates now" button
 *  - Updates card on mobile says updates are manual and opens the releases page
 *  - Updates card on a package-managed desktop copy says where updates come from, with no button
 *  - axe(container) audit clean on both UAs
 */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { HelpTab } from '@/components/settings/HelpTab'
import { useIsTouch } from '@/hooks/useIsTouch'
import * as clipboard from '@/lib/clipboard'
import { formatRelativeTime } from '@/lib/format-relative-time'
import { t } from '@/lib/i18n'
import { isOnboardingDone, markOnboardingDone } from '@/lib/onboarding'
import { SHOW_SHORTCUTS_EVENT } from '@/lib/overlay-events'
import { PREFERENCES, readPreference, type UpdateStatusValue } from '@/lib/preferences'
import { queryClient } from '@/lib/query-client'

// Stub the updater hook surface — the manual button shouldn't actually
// reach into the Tauri updater plugin from inside a unit test, and the
// persisted status is fed in directly via `useUpdateStatus` so each card
// state can be rendered deterministically.
const {
  mockCheckForUpdatesNow,
  mockUseUpdateStatus,
  mockUseSelfUpdateDisabled,
  mockResolveCurrentVersion,
} = vi.hoisted(() => ({
  mockResolveCurrentVersion: vi.fn<() => Promise<string | undefined>>(),
  mockCheckForUpdatesNow: vi.fn(async () => undefined),
  mockUseUpdateStatus: vi.fn<() => UpdateStatusValue>(),
  mockUseSelfUpdateDisabled: vi.fn<() => boolean | undefined>(),
}))

vi.mock('@/hooks/useUpdateCheck', () => ({
  checkForUpdatesNow: mockCheckForUpdatesNow,
  useUpdateStatus: () => mockUseUpdateStatus(),
  useSelfUpdateDisabled: () => mockUseSelfUpdateDisabled(),
  resolveCurrentVersion: mockResolveCurrentVersion,
}))

vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: vi.fn(() => false) }))

const { mockOpenUrl } = vi.hoisted(() => ({ mockOpenUrl: vi.fn(async () => true) }))

vi.mock('@/lib/open-url', () => ({ openUrl: mockOpenUrl }))

const DESKTOP_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36'

let originalUA: string

function setUserAgent(ua: string) {
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    get: () => ua,
  })
}

beforeEach(() => {
  originalUA = navigator.userAgent
  setUserAgent(DESKTOP_UA)
  localStorage.clear()
  vi.mocked(useIsTouch).mockReturnValue(false)
  mockCheckForUpdatesNow.mockClear()
  mockResolveCurrentVersion.mockResolvedValue('1.4.2')
  queryClient.clear()
  vi.mocked(toast.success).mockClear()
  vi.mocked(toast.error).mockClear()
  mockOpenUrl.mockClear()
  mockUseUpdateStatus.mockReset()
  mockUseUpdateStatus.mockReturnValue({ status: 'idle' })
  mockUseSelfUpdateDisabled.mockReset()
  mockUseSelfUpdateDisabled.mockReturnValue(false)
})

afterEach(() => {
  setUserAgent(originalUA)
})

describe('HelpTab', () => {
  it('renders the Report-a-bug button and fires onReportBugClick when clicked', async () => {
    const user = userEvent.setup()
    const onReportBugClick = vi.fn()
    render(<HelpTab onReportBugClick={onReportBugClick} />)

    const btn = screen.getByRole('button', { name: t('help.reportBugButton') })
    await user.click(btn)

    expect(onReportBugClick).toHaveBeenCalledOnce()
  })

  // Debug mode and the welcome tour moved here from General, under
  // Report a bug and above Updates.
  it('orders the reference, the guides, Report a bug, Debug mode, the welcome tour, then Updates', () => {
    render(<HelpTab onReportBugClick={vi.fn()} />)

    const rowTitles = Array.from(document.querySelectorAll('[data-slot="setting-row"]')).map(
      (row) => row.querySelector('p, label')?.textContent,
    )
    expect(rowTitles).toEqual([
      'Shortcuts and syntax',
      'Guides',
      t('help.reportBugTitle'),
      t('settings.debugMode.label'),
      t('settings.showWelcomeTour.title'),
      t('help.updateTitle'),
    ])
  })

  it.each([
    ['Shortcuts and syntax', 'Every keyboard shortcut, and what you can type in a line.', false],
    ['Writing guide', 'What you can type in a line, and what it becomes.', true],
  ])('opens the reference from %s', async (label, description, touch) => {
    vi.mocked(useIsTouch).mockReturnValue(touch)
    const opened = vi.fn()
    window.addEventListener(SHOW_SHORTCUTS_EVENT, opened)
    onTestFinished(() => window.removeEventListener(SHOW_SHORTCUTS_EVENT, opened))
    render(<HelpTab onReportBugClick={vi.fn()} />)

    expect(screen.getByText(label)).toBeInTheDocument()
    expect(screen.getByText(description)).toBeInTheDocument()
    const open = screen.getByRole('button', { name: `Open ${label}` })
    expect(open).toHaveTextContent(/^Open$/)
    await userEvent.setup().click(open)

    expect(opened).toHaveBeenCalledTimes(1)
  })

  it('opens the index of the guides in the browser', async () => {
    render(<HelpTab onReportBugClick={vi.fn()} />)

    const open = screen.getByRole('button', { name: 'Open Guides' })
    expect(open.closest('[data-slot="setting-row"]')).toHaveTextContent(/in English/)
    await userEvent.setup().click(open)

    expect(mockOpenUrl).toHaveBeenCalledExactlyOnceWith(
      'https://github.com/jfolcini/agaric/blob/main/docs/guides/README.md',
    )
  })

  it('Debug mode persists the flag across a remount', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<HelpTab onReportBugClick={vi.fn()} />)

    await user.click(screen.getByRole('switch', { name: t('settings.debugMode.label') }))
    expect(readPreference(PREFERENCES.debugMode)).toBe(true)

    unmount()
    render(<HelpTab onReportBugClick={vi.fn()} />)
    expect(screen.getByRole('switch', { name: t('settings.debugMode.label') })).toBeChecked()
  })

  it('Show welcome clears the onboarding flag so the welcome window returns', async () => {
    markOnboardingDone()
    const user = userEvent.setup()
    render(<HelpTab onReportBugClick={vi.fn()} />)

    await user.click(screen.getByRole('button', { name: t('settings.showWelcomeTour.button') }))

    expect(isOnboardingDone()).toBe(false)
  })

  it('starts with the version, which its button copies', async () => {
    const writeText = vi.spyOn(clipboard, 'writeText').mockResolvedValue()
    const user = userEvent.setup()
    render(<HelpTab onReportBugClick={vi.fn()} />)

    expect(await screen.findByText(t('help.version', { version: '1.4.2' }))).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: t('help.copyVersion') }))

    expect(writeText).toHaveBeenCalledExactlyOnceWith('1.4.2')
    expect(toast.success).toHaveBeenCalledWith(t('help.versionCopied'))
    expect(toast.error).not.toHaveBeenCalled()
    writeText.mockRestore()
  })

  it('says so when the version could not be copied', async () => {
    const writeText = vi.spyOn(clipboard, 'writeText').mockRejectedValue(new Error('denied'))
    const user = userEvent.setup()
    render(<HelpTab onReportBugClick={vi.fn()} />)

    await user.click(await screen.findByRole('button', { name: t('help.copyVersion') }))

    expect(toast.error).toHaveBeenCalledWith(t('help.versionCopyFailed'))
    expect(toast.success).not.toHaveBeenCalled()
    writeText.mockRestore()
  })

  it('names no version, and offers none to copy, while it is unknown', async () => {
    mockResolveCurrentVersion.mockResolvedValue(undefined)
    render(<HelpTab onReportBugClick={vi.fn()} />)

    await waitFor(() => expect(queryClient.getQueryData(['app-version'])).toBeNull())

    expect(screen.getByText('Agaric')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t('help.copyVersion') })).not.toBeInTheDocument()
  })

  it('renders the Updates card with the Check-now button on desktop', () => {
    render(<HelpTab onReportBugClick={vi.fn()} />)

    expect(screen.getByText(t('help.updateTitle'))).toBeInTheDocument()
    expect(screen.getByRole('button', { name: t('help.updateCheckNowButton') })).toBeInTheDocument()
    // Last-checked label defaults to "Never checked" when LS is empty.
    expect(screen.getByText(t('help.updateLastCheckedNever'))).toBeInTheDocument()
    expect(screen.queryByText(t('help.updatePackageManagedHint'))).not.toBeInTheDocument()
  })

  it('on a copy a package manager installed, says where updates come from and offers no check', async () => {
    mockUseSelfUpdateDisabled.mockReturnValue(true)
    mockUseUpdateStatus.mockReturnValue({ status: 'error' })
    const { container } = render(<HelpTab onReportBugClick={vi.fn()} />)

    const updateRow = screen.getByText(t('help.updateTitle')).closest('[data-slot="setting-row"]')
    expect(updateRow).toHaveTextContent(t('help.updatePackageManagedHint'))
    expect(updateRow).not.toHaveTextContent(t('help.updateDescription'))
    expect(
      screen.queryByRole('button', { name: t('help.updateCheckNowButton') }),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    await waitFor(
      async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })

  it('shows no check button or status until it knows whether this copy updates itself', () => {
    mockUseSelfUpdateDisabled.mockReturnValue(undefined)
    render(<HelpTab onReportBugClick={vi.fn()} />)

    expect(screen.getByText(t('help.updateTitle'))).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: t('help.updateCheckNowButton') }),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  // Each action sits in one setting row with the title and description it acts on.
  it('pairs each button with its title and description in a setting row', () => {
    render(<HelpTab onReportBugClick={vi.fn()} />)

    const bugRow = screen
      .getByRole('button', { name: t('help.reportBugButton') })
      .closest('[data-slot="setting-row"]')
    expect(bugRow).toHaveTextContent(t('help.reportBugDescription'))

    const updateRow = screen
      .getByRole('button', { name: t('help.updateCheckNowButton') })
      .closest('[data-slot="setting-row"]')
    expect(updateRow).toHaveTextContent(t('help.updateTitle'))
    expect(updateRow).toHaveTextContent(t('help.updateDescription'))
  })

  // Android has no store and no updater: the row says so and offers the releases page.
  it('on Android says the truth about updates and opens the releases page', async () => {
    setUserAgent(ANDROID_UA)
    const user = userEvent.setup()
    const { container } = render(<HelpTab onReportBugClick={vi.fn()} />)

    expect(container).not.toHaveTextContent('Play Store')
    expect(container).not.toHaveTextContent('checks for updates automatically')
    expect(container).toHaveTextContent(t('help.updateMobileHint'))
    expect(
      screen.queryByRole('button', { name: t('help.updateCheckNowButton') }),
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: t('help.updateOpenReleasesButton') }))

    expect(mockOpenUrl).toHaveBeenCalledExactlyOnceWith(
      'https://github.com/jfolcini/agaric/releases/latest',
    )
  })

  // Android's daily check found a newer release: the row names it.
  it('on Android names a newer release beside the releases button, and nothing otherwise', () => {
    setUserAgent(ANDROID_UA)
    mockUseUpdateStatus.mockReturnValue({ status: 'available', availableVersion: '0.24.0' })
    const { unmount } = render(<HelpTab onReportBugClick={vi.fn()} />)

    expect(screen.getByRole('status')).toHaveTextContent(
      t('help.updateAvailableStatus', { version: '0.24.0' }),
    )
    expect(
      screen.getByRole('button', { name: t('help.updateOpenReleasesButton') }),
    ).toBeInTheDocument()
    unmount()

    mockUseUpdateStatus.mockReturnValue({ status: 'up-to-date', currentVersion: '0.24.0' })
    render(<HelpTab onReportBugClick={vi.fn()} />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  // A copy Google Play installed takes its updates from Play, and Play forbids
  // pointing anywhere else.
  it('on an Android copy Google Play installed, says where updates come from and offers no releases page', async () => {
    setUserAgent(ANDROID_UA)
    mockUseSelfUpdateDisabled.mockReturnValue(true)
    mockUseUpdateStatus.mockReturnValue({ status: 'available', availableVersion: '0.24.0' })
    const { container } = render(<HelpTab onReportBugClick={vi.fn()} />)

    const updateRow = screen.getByText(t('help.updateTitle')).closest('[data-slot="setting-row"]')
    expect(updateRow).toHaveTextContent(t('help.updatePackageManagedHint'))
    expect(updateRow).not.toHaveTextContent(t('help.updateMobileHint'))
    expect(
      screen.queryByRole('button', { name: t('help.updateOpenReleasesButton') }),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    await waitFor(
      async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })

  it('on Android shows no releases button until it knows whether Google Play installed this copy', () => {
    setUserAgent(ANDROID_UA)
    mockUseSelfUpdateDisabled.mockReturnValue(undefined)
    render(<HelpTab onReportBugClick={vi.fn()} />)

    expect(screen.getByText(t('help.updateTitle'))).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: t('help.updateOpenReleasesButton') }),
    ).not.toBeInTheDocument()
  })

  it('has no a11y violations on Android with a newer release named', async () => {
    setUserAgent(ANDROID_UA)
    mockUseUpdateStatus.mockReturnValue({ status: 'available', availableVersion: '0.24.0' })
    const { container } = render(<HelpTab onReportBugClick={vi.fn()} />)
    await waitFor(
      async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })

  it('clicking Check now invokes checkForUpdatesNow', async () => {
    const user = userEvent.setup()
    const { checkForUpdatesNow } = await import('@/hooks/useUpdateCheck')
    vi.mocked(checkForUpdatesNow).mockClear()

    render(<HelpTab onReportBugClick={vi.fn()} />)

    await user.click(screen.getByRole('button', { name: t('help.updateCheckNowButton') }))

    expect(checkForUpdatesNow).toHaveBeenCalledOnce()
  })

  it('has no a11y violations on desktop', async () => {
    const { container } = render(<HelpTab onReportBugClick={vi.fn()} />)
    await waitFor(
      async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })

  it('has no a11y violations on mobile', async () => {
    setUserAgent(ANDROID_UA)
    const { container } = render(<HelpTab onReportBugClick={vi.fn()} />)
    await waitFor(
      async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })

  // The Updates card renders the persisted status for every state so
  // the control is never a bare, stateless button.
  describe('persistent update status (#3076)', () => {
    it('renders "Up to date (v…)" with a relative last-checked time', () => {
      const iso = new Date(Date.now() - 5 * 60 * 1000).toISOString()
      mockUseUpdateStatus.mockReturnValue({
        status: 'up-to-date',
        currentVersion: '0.9.1',
        lastCheckedAt: iso,
      })
      render(<HelpTab onReportBugClick={vi.fn()} />)
      expect(screen.getByRole('status')).toHaveTextContent(
        t('help.updateUpToDateLabel', { version: '0.9.1' }),
      )
      expect(
        screen.getByText(t('help.updateLastCheckedLabel', { ago: formatRelativeTime(iso, t) })),
      ).toBeInTheDocument()
    })

    it('renders a version-less "Up to date" when the running version is unknown', () => {
      mockUseUpdateStatus.mockReturnValue({ status: 'up-to-date' })
      render(<HelpTab onReportBugClick={vi.fn()} />)
      expect(screen.getByRole('status')).toHaveTextContent(t('help.updateUpToDateLabelNoVersion'))
    })

    it('renders "Update available: v…" when a newer release exists', () => {
      mockUseUpdateStatus.mockReturnValue({
        status: 'available',
        availableVersion: '2.0.0',
        currentVersion: '0.9.1',
      })
      render(<HelpTab onReportBugClick={vi.fn()} />)
      expect(screen.getByRole('status')).toHaveTextContent(
        t('help.updateAvailableStatus', { version: '2.0.0' }),
      )
    })

    it('says a check failed, and Try again checks again', async () => {
      const user = userEvent.setup()
      mockUseUpdateStatus.mockReturnValue({ status: 'error' })
      render(<HelpTab onReportBugClick={vi.fn()} />)
      expect(screen.getByRole('status')).toHaveTextContent(t('help.updateCheckFailedLabel'))

      await user.click(screen.getByRole('button', { name: t('help.updateTryAgain') }))

      expect(mockCheckForUpdatesNow).toHaveBeenCalledTimes(1)
    })

    it('disables the button and shows "Checking…" while a check is in flight', () => {
      mockUseUpdateStatus.mockReturnValue({ status: 'checking' })
      render(<HelpTab onReportBugClick={vi.fn()} />)
      expect(screen.getByRole('button', { name: t('help.updateCheckingLabel') })).toBeDisabled()
      expect(screen.getByRole('status')).toHaveTextContent(t('help.updateCheckingLabel'))
    })

    it('has no a11y violations in the error state', async () => {
      mockUseUpdateStatus.mockReturnValue({
        status: 'error',
        lastCheckedAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      })
      const { container } = render(<HelpTab onReportBugClick={vi.fn()} />)
      await waitFor(
        async () => {
          const results = await axe(container)
          expect(results).toHaveNoViolations()
        },
        { timeout: 5000 },
      )
    })
  })
})
