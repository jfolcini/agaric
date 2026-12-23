/**
 * E2E — first-run Welcome modal: shown on a fresh vault, dismissed with
 * "Start writing", and not shown on the next launch.
 *
 * In `e2e/` because the whole contract is frontend: the onboarding flag lives in
 * localStorage (`@/lib/onboarding`) and the App shell's `useWelcomeGate` reads it
 * once per launch. "Show the welcome again" from Settings › About is covered by
 * `settings-help.spec.ts`.
 *
 * Runs on an iPhone 13 profile because there the gate's "no welcome" decision
 * renders something: the gesture coach-mark mounts only when `!showWelcome`
 * (App.tsx). Waiting for it proves the next launch has decided, so the modal's
 * absence is not a read taken before its lazy chunk arrived.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { blurEditors, expect, navigateToView, openSettingsTab, test, waitForBoot } from './helpers'

const iPhone13 = devices['iPhone 13']

test.use({
  viewport: iPhone13.viewport,
  hasTouch: iPhone13.hasTouch,
  isMobile: iPhone13.isMobile,
  deviceScaleFactor: iPhone13.deviceScaleFactor,
  userAgent: iPhone13.userAgent,
  // A fresh vault: neither the onboarding nor the coach-mark flag the config seeds.
  storageState: { cookies: [], origins: [] },
})

test('Welcome modal shows on first run, dismisses, and stays dismissed on the next launch @boot @mobile', async ({
  page,
}) => {
  await waitForBoot(page)

  const welcome = page.getByRole('dialog', { name: 'Welcome to Agaric' })
  await expect(welcome).toBeVisible()
  // Start writing holds the focus, so Enter dismisses, but draws no ring before the user has acted.
  const start = welcome.getByRole('button', { name: 'Start writing' })
  await expect(start).toBeFocused()
  expect(await start.evaluate((el) => el.matches(':focus-visible'))).toBe(false)
  await start.click()
  await expect(welcome).toHaveCount(0)

  // Next launch: a fresh boot sharing this browser's storage.
  const nextLaunch = await page.context().newPage()
  await waitForBoot(nextLaunch)
  await expect(nextLaunch.getByRole('dialog', { name: 'Touch gestures' })).toBeVisible()
  await expect(nextLaunch.getByRole('dialog', { name: 'Welcome to Agaric' })).toHaveCount(0)
})

const editor = (page: Page): Locator =>
  page.locator('[data-testid="block-editor"] [contenteditable="true"]')

/**
 * Close the welcome with `close`, type, and read the words back from today's
 * block. In the Work space, whose journal is empty as a new vault's is: there
 * the day's first block takes the caret at boot.
 */
async function typeAfterClosing(
  page: Page,
  close: (welcome: Locator) => Promise<void>,
): Promise<void> {
  await page.addInitScript((spaceId) => {
    localStorage.setItem(
      'agaric:space',
      JSON.stringify({ state: { currentSpaceId: spaceId }, version: 0 }),
    )
  }, SEED_IDS.SPACE_WORK)
  await waitForBoot(page)
  const welcome = page.getByRole('dialog', { name: 'Welcome to Agaric' })
  await expect(welcome).toBeVisible()
  await close(welcome)
  await expect(welcome).toHaveCount(0)

  // The caret is back in the day's block: no click before the keys.
  await expect(editor(page)).toBeFocused()
  await page.keyboard.type('Buy milk')
  await expect(editor(page)).toHaveText('Buy milk')

  await blurEditors(page)
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await expect(page.getByTestId('block-static')).toHaveText(['Buy milk'])
}

test("the first words typed after Start writing land in today's block, on a phone @boot @mobile @journal", async ({
  page,
}) => {
  await typeAfterClosing(page, (welcome) =>
    welcome.getByRole('button', { name: 'Start writing' }).click(),
  )
})

test.describe('on a desktop @boot @journal', () => {
  const desktop = devices['Desktop Chrome']
  test.use({
    viewport: desktop.viewport,
    hasTouch: false,
    isMobile: false,
    deviceScaleFactor: 1,
    userAgent: desktop.userAgent,
  })

  const closings: ReadonlyArray<[string, (welcome: Locator) => Promise<void>]> = [
    ['Start writing', (welcome) => welcome.getByRole('button', { name: 'Start writing' }).click()],
    ['Escape', (welcome) => welcome.page().keyboard.press('Escape')],
    ['the close button', (welcome) => welcome.getByRole('button', { name: 'Close' }).click()],
    [
      'a click outside',
      (welcome) =>
        welcome
          .page()
          .locator('[data-slot="dialog-overlay"]')
          .click({ position: { x: 5, y: 5 } }),
    ],
  ]

  // On a slow first start the welcome is up before the day has its first block, so that
  // block's editor opens behind the dialog, which refuses it the focus.
  test('closing the welcome puts the caret in a block that opened behind it', async ({ page }) => {
    await page.addInitScript(() => {
      const welcomeHasFocus = async () => {
        while (!document.activeElement?.closest('[data-testid="welcome-modal"]')) {
          await new Promise(requestAnimationFrame)
        }
      }
      type Invoke = (cmd: string, ...rest: unknown[]) => Promise<unknown>
      let internals: object | undefined
      let invoke: Invoke | undefined
      Object.defineProperty(window, '__TAURI_INTERNALS__', {
        get: () => internals,
        set: (installed: object) => {
          internals ??= Object.defineProperty(installed, 'invoke', {
            get:
              () =>
              async (cmd: string, ...rest: unknown[]) => {
                if (cmd === 'create_block') await welcomeHasFocus()
                return invoke?.(cmd, ...rest)
              },
            set: (mocked: Invoke) => {
              invoke = mocked
            },
          })
        },
      })
    })
    await typeAfterClosing(page, async (welcome) => {
      await expect(editor(page)).toBeVisible()
      await welcome.page().keyboard.press('Escape')
    })
  })

  test('Start writing in the welcome Settings opens puts the caret in today', async ({ page }) => {
    await typeAfterClosing(page, async (welcome) => {
      await welcome.getByRole('button', { name: 'Close' }).click()
      await navigateToView(page, 'Settings')
      await openSettingsTab(page, 'About')
      await page.getByRole('button', { name: 'Show welcome', exact: true }).click()
      await welcome.getByRole('button', { name: 'Start writing' }).click()
    })
  })

  for (const [name, close] of closings) {
    test(`the first words typed after closing the welcome with ${name} land in today's block`, async ({
      page,
    }) => {
      await typeAfterClosing(page, close)
    })
  }
})
