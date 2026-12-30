import { devices } from '@playwright/test'

import {
  expect,
  getInvokeCalls,
  installIpcRecorder,
  ipc,
  navigateMobile,
  navigateToView,
  openSettingsTab,
  test,
  waitForBoot,
} from './helpers'

const pixel = devices['Pixel 7']

test.describe('Settings panel @settings @pages', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    // Wait for app to boot
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
    // Navigate to Settings
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
  })

  test('Settings view opens from sidebar', async ({ page }) => {
    // Tab bar should be visible
    await expect(page.getByRole('tablist')).toBeVisible()
  })

  // Every tab in `TAB_GROUPS` order, so the rail reads
  // top-to-bottom exactly as listed here.
  test('the rail lists all 13 tabs in order, and each is clickable', async ({ page }) => {
    const tabNames = [
      // Workspace
      'General',
      'Appearance',
      'Editor',
      'Keyboard',
      'Tasks & reminders',
      'Spaces',
      'Properties',
      // Integrations
      'Agent access',
      'GitHub & GitLab',
      // Data & sync
      'Sync & devices',
      'Data',
      // Help
      'About',
      'App health',
    ]
    await expect(page.getByRole('tab')).toHaveText(tabNames)
    for (const name of tabNames) {
      const tab = page.getByRole('tab', { name, exact: true })
      await tab.click()
      await expect(tab).toHaveAttribute('aria-selected', 'true')
    }
  })

  test('General tab is selected by default', async ({ page }) => {
    const generalTab = page.getByRole('tab', { name: 'General' })
    await expect(generalTab).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('[data-testid="settings-panel-general"]')).toBeVisible()
  })

  test('Keyboard settings tab renders shortcut list', async ({ page }) => {
    await page.getByRole('tab', { name: 'Keyboard' }).click()
    await expect(page.locator('[data-testid="settings-panel-keyboard"]')).toBeVisible()
    await expect(page.locator('[data-testid="keyboard-settings-tab"]')).toBeVisible()

    // The tab names the panel, so it has no title of its own.
    await expect(page.getByRole('button', { name: 'Reset all to defaults' })).toBeVisible()
    await expect(page.locator('kbd').first()).toBeVisible()
  })

  test('Data settings tab renders controls', async ({ page }) => {
    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('[data-testid="settings-panel-data"]')).toBeVisible()

    // Import and Export panels should be visible
    await expect(page.locator('[data-testid="import-panel-title"]')).toBeVisible()
    await expect(page.locator('[data-testid="export-panel-title"]')).toBeVisible()
  })

  // Editor tab was never opened by any spec that drives the actual
  // Settings UI (emoji-picker.spec.ts flips the underlying localStorage key
  // directly, bypassing this panel entirely).
  test('Editor tab renders its toggles and the emoji-picker toggle flips state', async ({
    page,
  }) => {
    await page.getByRole('tab', { name: 'Editor' }).click()
    await expect(page.locator('[data-testid="settings-panel-editor"]')).toBeVisible()

    const emojiToggle = page.locator('[data-testid="emoji-picker-toggle"]')
    const tabIndentToggle = page.locator('[data-testid="tab-indent-toggle"]')
    await expect(emojiToggle).toBeVisible()
    await expect(tabIndentToggle).toBeVisible()
    await expect(page.locator('[data-testid="external-image-policy-select"]')).toBeVisible()

    // Representative interaction: the emoji-picker toggle defaults on
    // (EMOJI_PICKER_ENABLED_KEY default `true`) and flips off on click —
    // no IPC involved, so the state change is synchronous and reliable.
    await expect(emojiToggle).toHaveAttribute('aria-checked', 'true')
    await emojiToggle.click()
    await expect(emojiToggle).toHaveAttribute('aria-checked', 'false')
  })

  // Notifications tab was never opened by any spec. It is
  // Tasks & reminders now.
  test('Tasks & reminders tab gates the reminder time on the switch, not the test-send button', async ({
    page,
  }) => {
    await page.getByRole('tab', { name: 'Tasks & reminders' }).click()
    await expect(page.locator('[data-testid="settings-panel-notifications"]')).toBeVisible()

    const enabledSwitch = page.locator('[data-testid="notifications-enabled-switch"]')
    const sendTestButton = page.locator('[data-testid="notifications-send-test-button"]')
    await expect(enabledSwitch).toBeVisible()
    // A desktop grants it without asking.
    await expect(
      page.locator('[data-testid="notifications-request-permission-button"]'),
    ).toHaveCount(0)

    // The reminder time is disabled until the switch is on; the test
    // button checks the OS path, so it works with reminders off.
    // The preference is backend state (`set_reminder_settings`),
    // so leaving and re-entering the tab must re-read it as on.
    const reminderTime = page.locator('[data-testid="notifications-reminder-time"]')
    await expect(enabledSwitch).toHaveAttribute('aria-checked', 'false')
    await expect(sendTestButton).toBeEnabled()
    await expect(reminderTime).toBeDisabled()
    await enabledSwitch.click()
    await expect(enabledSwitch).toHaveAttribute('aria-checked', 'true')
    await expect(reminderTime).toBeEnabled()

    await page.getByRole('tab', { name: 'General' }).click()
    await page.getByRole('tab', { name: 'Tasks & reminders' }).click()
    await expect(enabledSwitch).toHaveAttribute('aria-checked', 'true')
    await expect(reminderTime).toHaveValue('09:00')
  })

  // About tab (Help group) was never opened by any spec (bug-report-dialog.spec.ts
  // dispatches the `agaric:report-bug` window event directly rather than
  // clicking the Settings › Help › About "Report a Bug" button).
  test('About tab renders report-bug and update-check controls, and opens the bug-report dialog', async ({
    page,
  }) => {
    await page.getByRole('tab', { name: 'About' }).click()
    await expect(page.locator('[data-testid="settings-panel-help"]')).toBeVisible()

    const reportBugButton = page.getByRole('button', { name: 'Report a bug' })
    await expect(reportBugButton).toBeVisible()
    await expect(
      page.getByRole('button', { name: /^(Try again|Check for updates now)$/ }),
    ).toBeVisible()

    // Representative interaction: click through to the real dialog (rather
    // than dispatching the underlying window event directly, which is all
    // bug-report-dialog.spec.ts exercises).
    await reportBugButton.click()
    await expect(page.getByTestId('bug-report-body')).toBeVisible()
  })

  // The result of a Run in App health rides along with a bug report
  // filed from Help. Sync status moved out to Sync & devices.
  test('App health runs the integrity check and a bug report from Help carries it', async ({
    page,
  }) => {
    await page.getByRole('tab', { name: 'App health' }).click()
    const panel = page.locator('[data-testid="settings-panel-status"]')
    await expect(panel.getByText('Details for a bug report')).toBeVisible()
    await expect(panel.getByTestId('sync-panel-title')).toHaveCount(0)

    await panel.getByRole('button', { name: 'Run check' }).click()
    await expect(panel.getByText('Everything is in order')).toBeVisible()

    await page.getByRole('tab', { name: 'About' }).click()
    await page.getByRole('button', { name: 'Report a bug' }).click()
    await expect(page.getByTestId('bug-report-preview')).toContainText('## Integrity check')
  })

  // The mock has no derived tables to diverge, so this stubs the one IPC to
  // hand back the diverged result a real vault can produce.
  test('a diverged integrity check opens a bug report that carries it', async ({ page }) => {
    await page.evaluate(() => {
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__
      const invoke = internals.invoke.bind(internals)
      internals.invoke = (c, a) =>
        c === 'compute_reconciliation_report'
          ? Promise.resolve({
              blocks_scanned: 1865,
              today: '2026-10-19',
              total_divergences: 2,
              artefacts: [
                {
                  artefact: 'pages_cache.last_edited_ms',
                  count: 2,
                  sample_keys: ['01M5500000000000000000000A', '01M5500000000000000000000B'],
                },
              ],
            })
          : invoke(c, a)
    })
    await page.getByRole('tab', { name: 'App health' }).click()
    const panel = page.locator('[data-testid="settings-panel-status"]')
    await panel.getByRole('button', { name: 'Run check' }).click()
    await expect(panel.getByTestId('integrity-summary')).toBeVisible()

    await panel.getByRole('button', { name: 'Report a bug' }).click()

    await expect(page.getByLabel('Short title')).toHaveValue('Integrity check: 2 divergences')
    await expect(page.getByTestId('bug-report-preview')).toContainText(
      '2 divergences over 1865 blocks scanned, 2026-10-19.',
    )
  })

  // Agent access tab was never opened by any spec. Deeper
  // toggle / activity-feed coverage lives in e2e/agent-access.spec.ts; this
  // is the tab-rail-level smoke check plus one representative interaction.
  test('Agent access tab renders the MCP switch and it round-trips', async ({ page }) => {
    await page.getByRole('tab', { name: 'Agent access' }).click()
    await expect(page.locator('[data-testid="settings-panel-agent"]')).toBeVisible()

    const toggle = page.getByRole('switch', { name: 'Let agents connect' })
    const socket = page.locator('[data-testid="mcp-socket-path"]')
    await expect(toggle).toBeVisible()
    // The socket path shows only while the switch is on.
    await expect(socket).toHaveCount(0)

    await toggle.click()
    await expect(page.getByText('Agent access enabled')).toBeVisible()
    await expect(socket).toBeVisible()
  })

  // The `?settings=<tab>` deep link (docs/features/settings.md)
  // was never exercised by any spec.
  test('?settings=<tab> deep link is written to the URL and restored on reload', async ({
    page,
  }) => {
    await page.getByRole('tab', { name: 'Tasks & reminders' }).click()
    await expect(page.getByRole('tab', { name: 'Tasks & reminders' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(page.url()).toContain('settings=notifications')

    await page.reload()

    // The persisted `currentView` (localStorage, zustand) lands the app
    // back on Settings, and `readActiveTab()` reads the `?settings=` query
    // param (which outranks the separately-persisted active-tab
    // preference) to re-select Notifications without the user re-clicking.
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
    await expect(page.getByRole('tab', { name: 'Tasks & reminders' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(page.locator('[data-testid="settings-panel-notifications"]')).toBeVisible()
  })

  // The Edit history tab is gone; its old links land on Data instead of a blank panel.
  test('an old ?settings=history link lands on Data', async ({ page }) => {
    await page.goto('/?settings=history')

    await expect(page.getByRole('tab', { name: 'Data', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(page.url()).toContain('settings=data')
  })

  test('Navigate away and back restores the last selected tab', async ({ page }) => {
    // Partial: SettingsView persists `activeTab` to localStorage under
    // `agaric-settings-active-tab` so navigating away and coming back keeps
    // the user's place, instead of remounting straight onto General. The
    // "General is selected on first visit" invariant lives in the
    // `General tab is selected by default` test above, which runs in a
    // fresh browser context with empty localStorage.

    // Switch to Appearance tab
    await page.getByRole('tab', { name: 'Appearance' }).click()
    await expect(page.getByRole('tab', { name: 'Appearance' })).toHaveAttribute(
      'aria-selected',
      'true',
    )

    // Navigate away to Journal
    await page.getByRole('button', { name: 'Journal', exact: true }).click()
    // Wait until we're on the Journal view (Settings panel is gone)
    await expect(page.locator('[data-testid="settings-panel-appearance"]')).not.toBeVisible()

    // Navigate back to Settings — the previously selected Appearance tab
    // should still be active.
    await page.getByRole('button', { name: 'Settings', exact: true }).click()

    await expect(page.getByRole('tab', { name: 'Appearance' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(page.locator('[data-testid="settings-panel-appearance"]')).toBeVisible()
    // And General should NOT be re-selected.
    await expect(page.getByRole('tab', { name: 'General' })).toHaveAttribute(
      'aria-selected',
      'false',
    )
  })
})

test.describe('Settings › Tasks & reminders with notifications allowed @settings @journal', () => {
  // The browser's grant answers the plugin's permission check, as the OS does in the app.
  test.use({ permissions: ['notifications'] })

  test('the line under the reminders switch turns keep running on, and General shows it on', async ({
    page,
  }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'Tasks & reminders')
    const reminders = page.getByRole('switch', { name: 'Remind me about due tasks' })
    const line = page.getByText('Reminders stop when you close Agaric.')
    await expect(reminders).not.toBeChecked()
    await expect(line).toHaveCount(0)

    await reminders.click()
    await expect(line).toBeVisible()
    await page.getByRole('button', { name: 'Keep running', exact: true }).click()
    await expect(line).toHaveCount(0)
    await expect(reminders).toBeFocused()

    await navigateToView(page, 'Journal')
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'General')
    const keepRunning = page.getByRole('switch', { name: 'Keep running when I close the window' })
    await expect(keepRunning).toBeChecked()
    expect(await ipc<boolean>(page, 'get_keep_running', {})).toBe(true)
    await keepRunning.click()
    await expect.poll(() => ipc<boolean>(page, 'get_keep_running', {})).toBe(false)

    await openSettingsTab(page, 'Tasks & reminders')
    await expect(line).toBeVisible()
  })
})

// Only a phone asks: a desktop grants it.
test.describe('Settings › Tasks & reminders on a phone @settings @journal @mobile', () => {
  test.use({
    permissions: ['notifications'],
    viewport: pixel.viewport,
    userAgent: pixel.userAgent,
    hasTouch: true,
    isMobile: true,
  })

  test('Request permission and Send test notification report back, and the test reaches the notifier', async ({
    page,
  }) => {
    await waitForBoot(page)
    await installIpcRecorder(page)
    await navigateMobile(page, 'Settings')
    await openSettingsTab(page, 'Tasks & reminders')
    const panel = page.getByTestId('settings-panel-notifications')

    await panel.getByRole('button', { name: 'Request permission', exact: true }).click()
    await expect(page.getByText('Notification permission granted', { exact: true })).toBeVisible()

    await panel.getByRole('switch', { name: 'Remind me about due tasks' }).click()
    await panel.getByRole('button', { name: 'Send test notification', exact: true }).click()
    await expect(page.getByText('Test notification sent', { exact: true })).toBeVisible()
    const calls = await getInvokeCalls(page, 'notify_task')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ notification: { title: 'Agaric test notification' } })
  })
})

test.describe('Finding a setting @settings', () => {
  // Short enough that a row at the foot of its section starts off screen.
  test.use({ viewport: { width: 1280, height: 480 } })

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Settings')
  })

  test('"backup" and Enter land on the daily snapshot, tinted for a moment', async ({ page }) => {
    const field = page.getByRole('combobox', { name: 'Find a setting' })
    await field.fill('backup')
    await expect(page.getByRole('option')).toHaveText('Daily snapshotData')
    await field.press('Enter')

    await expect(page.getByRole('heading', { name: 'Data', level: 2, exact: true })).toBeVisible()
    const row = page
      .getByTestId('settings-panel-data')
      .locator('[data-slot="setting-row"]', { hasText: 'Daily snapshot' })
    await expect(row).toBeFocused()
    await expect(row).toBeInViewport({ ratio: 1 })
    await expect(row).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(row).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    // The focus stays on the row, so it still shows once the tint is gone.
    await expect(row).toHaveCSS('outline-style', 'solid')
    await expect(page.getByRole('tab', { name: 'Data', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  test('"tutorial" finds the guides, which open in the browser', async ({ page }) => {
    await page.getByRole('combobox', { name: 'Find a setting' }).fill('tutorial')
    await page.getByRole('option', { name: 'Guides' }).click()
    await installIpcRecorder(page)
    await page.getByRole('button', { name: 'Open Guides' }).click()

    await expect
      .poll(() => getInvokeCalls(page, 'plugin:opener|open_url'))
      .toMatchObject([{ url: expect.stringMatching(/\/docs\/guides\/README\.md$/) }])
  })

  test('a section opens at its title, wherever the last one was scrolled', async ({ page }) => {
    // Tall enough for the rail to be pinned: reaching a tab that is not scrolls the view up.
    await page.setViewportSize({ width: 1440, height: 900 })
    const main = page.locator('#main-content')
    await openSettingsTab(page, 'Keyboard')
    await main.evaluate((el) => el.scrollTo(0, 1500))
    await expect.poll(() => main.evaluate((el) => el.scrollTop)).toBe(1500)
    await openSettingsTab(page, 'Appearance')
    await expect(
      page.getByRole('heading', { name: 'Appearance', exact: true }).first(),
    ).toBeInViewport()
    expect(await main.evaluate((el) => el.scrollTop)).toBe(0)
  })

  test('the last of many results is a scroll of the list away', async ({ page }) => {
    // Tall enough for the rail to be pinned, so the page's own scroll does not move it.
    await page.setViewportSize({ width: 1280, height: 800 })
    await openSettingsTab(page, 'Data')
    await page.getByRole('combobox', { name: 'Find a setting' }).fill('a')
    const list = page.getByRole('listbox', { name: 'Find a setting' })
    const last = list.getByRole('option').last()
    await expect(last).not.toBeInViewport()
    await expect(list).toBeInViewport({ ratio: 1 })

    await list.hover()
    await page.mouse.wheel(0, 2000)
    await expect(last).toBeInViewport({ ratio: 1 })
  })

  test('names what it did not find, and Clear brings the sections back', async ({ page }) => {
    await page.getByRole('combobox', { name: 'Find a setting' }).fill('fnt')
    await expect(page.getByText('No setting called “fnt”.')).toBeVisible()
    await expect(page.getByRole('tablist', { name: 'Settings' })).toHaveCount(0)

    await page.getByRole('button', { name: 'Clear', exact: true }).click()
    await expect(page.getByRole('tablist', { name: 'Settings' })).toBeVisible()
  })
})
