/**
 * E2E — first run: the Welcome modal on a fresh vault, dismissed with "Start
 * writing", and on a phone the two gestures once the first line is written.
 * Neither comes on the next launch.
 *
 * In `e2e/` because the whole contract is frontend: the onboarding flag lives in
 * localStorage (`@/lib/onboarding`) and the App shell's `useWelcomeGate` reads it
 * once per launch. "Show the welcome again" from Settings › About is covered by
 * `settings-help.spec.ts`.
 *
 * Runs on an iPhone 13 profile, where both are shown.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  blurEditors,
  centerOf,
  expect,
  navigateToView,
  openFindInPageMobile,
  openSettingsTab,
  test,
  waitForBoot,
  withTouch,
} from './helpers'

const iPhone13 = devices['iPhone 13']

test.use({
  viewport: iPhone13.viewport,
  hasTouch: iPhone13.hasTouch,
  isMobile: iPhone13.isMobile,
  deviceScaleFactor: iPhone13.deviceScaleFactor,
  userAgent: iPhone13.userAgent,
  // A fresh vault: neither the onboarding nor the gestures flag the config seeds.
  storageState: { cookies: [], origins: [] },
})

test('Welcome modal shows on first run, and Start writing, which holds the focus, dismisses it @boot @mobile', async ({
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
})

const editor = (page: Page): Locator =>
  page.locator('[data-testid="block-editor"] [contenteditable="true"]')

/** Boot in the Work space, whose journal is empty as a new vault's is. */
async function bootInWork(page: Page): Promise<void> {
  await page.addInitScript((spaceId) => {
    localStorage.setItem(
      'agaric:space',
      JSON.stringify({ state: { currentSpaceId: spaceId }, version: 0 }),
    )
  }, SEED_IDS.SPACE_WORK)
  await waitForBoot(page)
}

/**
 * Close the welcome with `close`, type, and read the words back from today's
 * block, which takes the caret at boot. `afterLeaving` runs once the caret has
 * left the line.
 */
async function typeAfterClosing(
  page: Page,
  close: (welcome: Locator) => Promise<void>,
  afterLeaving?: () => Promise<void>,
): Promise<void> {
  await bootInWork(page)
  const welcome = page.getByRole('dialog', { name: 'Welcome to Agaric' })
  await expect(welcome).toBeVisible()
  await close(welcome)
  await expect(welcome).toHaveCount(0)

  // The caret is back in the day's block: no click before the keys.
  await expect(editor(page)).toBeFocused()
  await page.keyboard.type('Buy milk')
  await expect(editor(page)).toHaveText('Buy milk')

  await blurEditors(page)
  await afterLeaving?.()
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await expect(page.getByTestId('block-static')).toHaveText(['Buy milk'])
}

/** Holds the backend's answer to the day's first block until the welcome `has the focus` or `has gone`. */
async function holdFirstBlock(page: Page, until: 'has the focus' | 'has gone'): Promise<void> {
  await page.addInitScript((gone) => {
    const nextFrame = () => new Promise(requestAnimationFrame)
    const welcomeIs = async () => {
      while (!document.activeElement?.closest('[data-testid="welcome-modal"]')) await nextFrame()
      while (gone && document.querySelector('[data-testid="welcome-modal"]')) await nextFrame()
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
              if (cmd === 'create_block') await welcomeIs()
              return invoke?.(cmd, ...rest)
            },
          set: (mocked: Invoke) => {
            invoke = mocked
          },
        })
      },
    })
  }, until === 'has gone')
}

const gestures = (page: Page): Locator =>
  page.getByRole('dialog', { name: 'Two gestures worth knowing' })

test("the first words typed after Start writing land in today's block, and bring the two gestures, once @boot @mobile @journal", async ({
  page,
}) => {
  await typeAfterClosing(
    page,
    (welcome) => welcome.getByRole('button', { name: 'Start writing' }).click(),
    async () => {
      await expect(gestures(page).getByRole('listitem')).toHaveCount(2)
      await gestures(page).getByRole('button', { name: 'Got it' }).click()
      await expect(gestures(page)).toHaveCount(0)
    },
  )

  // Next launch: a fresh boot sharing this browser's storage, and its first line.
  const nextLaunch = await page.context().newPage()
  await nextLaunch.clock.install()
  await bootInWork(nextLaunch)
  await expect(editor(nextLaunch)).toBeFocused()
  await nextLaunch.keyboard.type('Buy bread')
  await blurEditors(nextLaunch)
  await expect(nextLaunch.getByTestId('block-static')).toHaveText(['Buy bread'])
  // Long enough for the sheet to come if it is going to.
  await nextLaunch.waitForLoadState('networkidle')
  await nextLaunch.clock.runFor(5000)
  await expect(nextLaunch.getByRole('dialog')).toHaveCount(0)
})

test('the gestures wait while Enter goes on to the next line @boot @mobile @journal', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('agaric-onboarding-done', 'true'))
  await bootInWork(page)
  await expect(editor(page)).toBeFocused()
  await page.keyboard.type('Buy milk')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('block-static')).toHaveText(['Buy milk'])
  await expect(editor(page)).toBeFocused()
  await page.keyboard.type('Buy bread', { delay: 300 })
  await expect(editor(page)).toHaveText('Buy bread')
  await expect(gestures(page)).toHaveCount(0)

  await blurEditors(page)
  await expect(gestures(page)).toBeVisible()
  await expect(page.getByTestId('block-static')).toHaveText(['Buy milk', 'Buy bread'])
})

test('the gestures wait for the search opened from the first line @boot @mobile @journal @search', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('agaric-onboarding-done', 'true'))
  await bootInWork(page)
  await expect(editor(page)).toBeFocused()
  await page.keyboard.type('Buy milk')
  const field = (await openFindInPageMobile(page)).locator('input')
  await expect(field).toBeFocused()
  // At a person's pace, so the sheet has the time to come if it is going to.
  await page.keyboard.type('milk', { delay: 300 })
  await expect(field).toHaveValue('milk')
  await expect(field).toBeFocused()
  await expect(gestures(page)).toHaveCount(0)

  await page.keyboard.press('Escape')
  await expect(gestures(page)).toBeVisible()
})

test('the gestures wait for a line held from the first one @boot @mobile @journal @editor', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('agaric-onboarding-done', 'true'))
  await bootInWork(page)
  await expect(editor(page)).toBeFocused()
  await page.keyboard.type('Buy milk')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('block-static')).toHaveText(['Buy milk'])
  const held = await centerOf(page.getByTestId('block-static'), 'the line to hold')
  await withTouch(page, async (touch) => {
    await touch.start(held.x, held.y)
    await expect(page.getByTestId('sortable-block-overlay')).toBeVisible()
    // Held on for longer than the sheet's wait.
    await page.waitForTimeout(1200)
    await expect(gestures(page)).toHaveCount(0)
    await touch.end()
  })
  await expect(page.getByRole('menu')).toBeVisible()
  await expect(gestures(page)).toHaveCount(0)

  await page.keyboard.press('Escape')
  await expect(gestures(page)).toBeVisible()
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
    await holdFirstBlock(page, 'has the focus')
    await typeAfterClosing(page, async (welcome) => {
      await expect(editor(page)).toBeVisible()
      await welcome.page().keyboard.press('Escape')
    })
  })

  // Slower still: the press on the button must not count as one that wants the focus elsewhere.
  for (const name of ['Close', 'Start writing']) {
    test(`${name} in the welcome puts the caret in a block that comes after`, async ({ page }) => {
      await holdFirstBlock(page, 'has gone')
      await typeAfterClosing(page, (welcome) => welcome.getByRole('button', { name }).click())
    })
  }

  test("letters typed while the welcome fades away are the first of today's block", async ({
    page,
  }) => {
    await bootInWork(page)
    const welcome = page.getByRole('dialog', { name: 'Welcome to Agaric' })
    await expect(welcome.getByRole('button', { name: 'Start writing' })).toBeFocused()
    // At a quick typist's pace, on through the end of the fade and to a second line.
    await page.keyboard.press('Escape', { delay: 80 })
    await page.keyboard.type('Dear diary', { delay: 80 })
    await page.keyboard.press('Enter')
    await page.keyboard.type('and more', { delay: 80 })
    await expect(page.getByTestId('block-static')).toHaveText(['Dear diary'])
    await expect(editor(page)).toHaveText('and more')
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
