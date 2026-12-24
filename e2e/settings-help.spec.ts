import { devices, type Page } from '@playwright/test'

import { MOCK_APP_VERSION } from '../src/lib/tauri-mock/seed'
import {
  activeDialog,
  answerUpdateCheck,
  clearConsoleErrors,
  expect,
  focusBlock,
  getConsoleErrors,
  navigateToView,
  openSettingsTab,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

/**
 * Settings › Help: the reference, which `/help` opens too, the debug-mode switch, the welcome-tour reset and
 * the manual update check (absent on a copy a package manager installed), each
 * driven from the About tab and judged by what the user then sees. All are
 * frontend state the mock can show failing.
 */

async function openAbout(page: Page): Promise<void> {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'About')
  await expect(page.getByTestId('settings-panel-help')).toBeVisible()
}

/** Pair as the joiner with any passphrase and return the error banner's message. */
async function failPairing(page: Page) {
  await openSettingsTab(page, 'Sync & devices')
  await page.getByRole('button', { name: /pair new device/i }).click()
  const dialog = activeDialog(page)
  await dialog.getByRole('button', { name: /have a code from the other device/i }).click()
  const words = dialog.locator('input[aria-label*="Passphrase word"]')
  await expect(words).toHaveCount(4)
  for (const [i, word] of ['alpha', 'bravo', 'charlie', 'delta'].entries()) {
    await words.nth(i).fill(word)
  }
  await dialog.getByRole('button', { name: 'Pair', exact: true }).click()
  return dialog.getByRole('alert').locator('p')
}

test.describe('Settings › Help @settings @sync @boot', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Shortcuts and syntax and /help both open the reference', async ({ page }) => {
    const reference = page.getByRole('dialog', { name: 'Quick reference' })
    await openAbout(page)
    await page.getByRole('button', { name: 'Open Shortcuts and syntax' }).click()
    await expect(reference.getByTestId('essential-table')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(reference).toHaveCount(0)

    await navigateToView(page, 'Journal')
    const editor = await focusBlock(page, 0)
    const text = (await editor.textContent()) ?? ''
    await (await typeSlashCommand(page, 'help')).getByRole('option', { name: /^HELP/ }).click()
    await expect(reference).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(reference).toHaveCount(0)
    // The caret is back in the line, which holds none of the command.
    await expect(editor).toBeFocused()
    await expect(editor).toHaveText(text)
  })

  test('debug mode appends the error kind to a failure message, and off drops it', async ({
    page,
  }) => {
    // Every toast is handed translated copy, so the kind shows on an inline
    // banner that formats the raw rejection: the pairing dialog's.
    await page.evaluate(() => {
      ;(
        window as unknown as { __injectMockError: (cmd: string, err: unknown) => void }
      ).__injectMockError('confirm_pairing', {
        kind: 'invalid_operation',
        message: 'Invalid operation: the code was already used',
      })
    })
    const debugSwitch = page.getByRole('switch', { name: 'Debug mode' })

    await openAbout(page)
    await debugSwitch.click()
    await expect(debugSwitch).toHaveAttribute('aria-checked', 'true')
    await expect(await failPairing(page)).toHaveText(
      'Pairing failed: the code was already used · code: invalid_operation',
    )
    await page.keyboard.press('Escape')
    await expect(activeDialog(page)).toHaveCount(0)

    await openSettingsTab(page, 'About')
    await debugSwitch.click()
    await expect(debugSwitch).toHaveAttribute('aria-checked', 'false')
    await expect(await failPairing(page)).toHaveText('Pairing failed: the code was already used')

    // Each failed pair logs the rejection.
    expect(getConsoleErrors(page).filter((e) => e.includes('Pairing failed'))).toHaveLength(2)
    clearConsoleErrors(page)
  })

  test('Show welcome reopens the welcome, whose Start writing goes to today and marks onboarding done', async ({
    page,
  }) => {
    const welcome = page.getByTestId('welcome-modal')
    await openAbout(page)
    await page.getByRole('button', { name: 'Show welcome', exact: true }).click()
    await expect(welcome).toBeVisible()
    await expect(welcome.getByText('Welcome to Agaric', { exact: true })).toBeVisible()

    await welcome.getByRole('button', { name: 'Start writing', exact: true }).click()
    await expect(welcome).toHaveCount(0)
    await expect(page.getByRole('tab', { name: 'Daily view' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    // Today has notes: the cursor is in the last of them.
    await expect(
      page.locator('[data-testid="block-editor"] [contenteditable="true"]'),
    ).toBeFocused()
    await expect(
      page.getByTestId('sortable-block').last().getByTestId('block-editor'),
    ).toBeVisible()

    // The next launch mounts the modal only without this flag (`useWelcomeGate`,
    // pinned in App.test.tsx). Its absence on a fresh boot is no evidence: the
    // modal is a lazy chunk, and nothing on screen says the chunk was never asked for.
    await expect
      .poll(() => page.evaluate(() => window.localStorage.getItem('agaric-onboarding-done')))
      .toBe('true')
  })

  test('a copy a package manager installed says where updates come from, and offers no check', async ({
    page,
  }) => {
    // The backend answers from the install itself (`self_update_disabled` in
    // src-tauri/src/lib.rs); the spec answers as a Snap or Store copy would.
    await page.evaluate(() => {
      const internals = (window as unknown as { __TAURI_INTERNALS__: Record<string, unknown> })
        .__TAURI_INTERNALS__
      const original = internals['invoke'] as (c: string, a?: unknown, o?: unknown) => unknown
      internals['invoke'] = (cmd: string, args?: unknown, opts?: unknown) =>
        cmd === 'self_update_disabled' ? Promise.resolve(true) : original(cmd, args, opts)
    })
    await openAbout(page)
    const panel = page.getByTestId('settings-panel-help')

    await expect(
      panel.getByText('Updates come from the store or package manager you installed Agaric from.'),
    ).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Check for updates now' })).toHaveCount(0)
    await expect(panel.getByRole('status')).toHaveCount(0)
  })

  test('Check for updates now reports up to date, then an available release', async ({ page }) => {
    await openAbout(page)
    const button = page.getByRole('button', { name: /^(Try again|Check for updates now)$/ })
    const status = page.getByTestId('settings-panel-help').getByRole('status')
    const toast = (text: string) => page.locator('[data-sonner-toast]').filter({ hasText: text })
    // The boot check fails on the mock; its outcome on the card means it is
    // over, so a click cannot join it and inherit its silence.
    await expect(status).toHaveText(/^Couldn't check for updates/)

    await answerUpdateCheck(page, null)
    await button.click()
    await expect(toast("You're on the latest version")).toBeVisible()
    await expect(status).toHaveText(`Up to date (v${MOCK_APP_VERSION})`)

    await answerUpdateCheck(page, {
      rid: 1,
      currentVersion: '1.0.0',
      version: '9.9.9',
      date: null,
      body: '',
      rawJson: {},
    })
    await button.click()
    await expect(toast('Agaric 9.9.9 is available')).toBeVisible()
    await expect(status).toHaveText('Update available: v9.9.9')
  })

  // Downloading and relaunching are the updater's and the process plugin's, which
  // only the real binary runs: the spec answers both and reads what Install handed them.
  test('Install & restart on an available release installs it, then relaunches', async ({
    page,
  }) => {
    await openAbout(page)
    await expect(page.getByTestId('settings-panel-help').getByRole('status')).toHaveText(
      /^Couldn't check for updates/,
    )
    await answerUpdateCheck(page, {
      rid: 7,
      currentVersion: '1.0.0',
      version: '9.9.9',
      date: null,
      body: '',
      rawJson: {},
    })
    await page.evaluate(() => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: Record<string, unknown>
        __installSteps?: string[]
      }
      const steps: string[] = []
      w.__installSteps = steps
      const internals = w.__TAURI_INTERNALS__
      const original = internals['invoke'] as (c: string, a?: unknown, o?: unknown) => unknown
      internals['invoke'] = (cmd: string, args?: unknown, opts?: unknown) => {
        if (cmd === 'flush_all_drafts') steps.push(cmd)
        if (cmd === 'plugin:updater|download') {
          steps.push(`${cmd} ${(args as { rid: number }).rid}`)
          return Promise.resolve(8)
        }
        if (cmd === 'plugin:updater|install') {
          const { updateRid, bytesRid } = args as { updateRid: number; bytesRid: number }
          steps.push(`${cmd} ${updateRid} ${bytesRid}`)
          return Promise.resolve(null)
        }
        if (cmd === 'plugin:process|restart') {
          steps.push(cmd)
          return Promise.resolve(null)
        }
        return original(cmd, args, opts)
      }
    })
    await page.getByRole('button', { name: 'Try again', exact: true }).click()
    const available = page
      .locator('[data-sonner-toast]')
      .filter({ hasText: 'Agaric 9.9.9 is available' })

    await available.getByRole('button', { name: 'Install & restart', exact: true }).click()
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { __installSteps: string[] }).__installSteps),
      )
      .toEqual([
        'flush_all_drafts',
        'plugin:updater|download 7',
        'plugin:updater|install 7 8',
        'plugin:process|restart',
      ])
  })
})

test.describe('on a phone @settings @mobile', () => {
  const phone = devices['iPhone 13']
  test.use({
    viewport: phone.viewport,
    hasTouch: phone.hasTouch,
    isMobile: phone.isMobile,
    deviceScaleFactor: phone.deviceScaleFactor,
    userAgent: phone.userAgent,
  })

  test('Writing guide and /help both open the syntax, with no keys', async ({ page }) => {
    // Desktop Chromium reports a keyboard even when emulating a phone, whose browser has no such API.
    await page.addInitScript(() => {
      Reflect.deleteProperty(Navigator.prototype, 'keyboard')
    })
    await waitForBoot(page)
    const guide = page.getByRole('dialog', { name: 'Writing guide' })
    await openAbout(page)
    await expect(page.getByText('Writing guide', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Open Writing guide' }).click()
    await expect(guide.getByRole('table')).toHaveCount(1)
    await expect(guide.locator('kbd')).toHaveCount(0)
    await guide.getByRole('button', { name: 'Close' }).click()
    await expect(guide).toHaveCount(0)

    await navigateToView(page, 'Journal')
    await focusBlock(page, 0)
    // As a phone's own keyboard types: with no key press, which would show a hardware one.
    await page.keyboard.insertText(' /help')
    await page.getByTestId('suggestion-list').getByRole('option', { name: /^HELP/ }).click()
    await expect(guide).toBeVisible()
  })
})
