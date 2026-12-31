// @real-backend
/**
 * The welcome's example page, on the real backend: its link, tag, task and date
 * are what the lines say they are, so each view they point at shows them, and
 * asking for the page again makes nothing new. In the Work space, which is empty
 * as a new vault is.
 */

import { devices, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  ipc,
  navigateToView,
  openPage,
  openSettingsTab,
  pageTitle,
  settleBackend,
  test,
  ungroupAgenda,
  waitForBoot,
} from './helpers'

const DESKTOP_LINES = [
  'This line is a block. Press Enter for another one.',
  'Tick this box.',
  'This one is due today. Click the date to change it.',
  'Lines can sit under other lines.',
  'Shift+Tab moves this line out, Tab moves it back in.',
  'On a new line, type / to add anything: a heading, a table, a photo.',
  'This is a link: Ideas. Type [[ to make your own.',
  'Tags gather lines from everywhere: example.',
  'Deleted something? Undo brings it back, and the Trash keeps it too.',
  'Done? Move this page and Ideas to the Trash, each from its ⋮ menu.',
]

const lines = (page: Page) => page.getByTestId('block-static')

const blockCount = (page: Page, title: string) =>
  ipc<{ page_id: string }>(page, 'resolve_page_title', {
    title,
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_WORK },
  }).then(({ page_id }) =>
    ipc<{ blocks: unknown[] }>(page, 'load_page_subtree', {
      rootBlockId: page_id,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_WORK },
    }).then(({ blocks }) => blocks.length),
  )

const lookAround = (page: Page) =>
  page
    .getByRole('dialog', { name: 'Welcome to Agaric' })
    .getByRole('button', { name: /^Look around an example page/ })
    .click()

test.beforeEach(async ({ page }) => {
  await page.addInitScript((spaceId) => {
    localStorage.setItem(
      'agaric:space',
      JSON.stringify({ state: { currentSpaceId: spaceId }, version: 0 }),
    )
  }, SEED_IDS.SPACE_WORK)
  await waitForBoot(page)
})

test.describe('the example page on a desktop @boot @pages @journal', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('its lines are what they talk about, in every view they point at, and it is made once', async ({
    page,
  }) => {
    await lookAround(page)

    await expect(pageTitle(page)).toHaveText('Start here')
    await expect(lines(page)).toHaveText(DESKTOP_LINES)
    await expect(page.getByTestId('task-marker')).toHaveCount(2)
    await settleBackend(page)

    // The task due today is in the Agenda.
    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: 'Agenda view' }).click()
    await ungroupAgenda(page)
    const due = page
      .getByTestId('agenda-results-item')
      .filter({ hasText: 'This one is due today.' })
    await expect(due.locator('.due-date-chip')).toHaveText('Today')

    // The tag's page lists its one line.
    await navigateToView(page, 'Tags')
    await page.getByTestId('tag-item-example').click()
    await expect(pageTitle(page)).toHaveText('example')
    await expect(page.getByText('Tags gather lines from everywhere')).toHaveCount(1)

    // Ideas shows the way back.
    await openPage(page, 'Ideas')
    await expect(lines(page).first()).toHaveText('Lines that link here are listed below.')
    const references = page.getByTestId('linked-references')
    await expect(references.locator('.linked-references-header')).toHaveText('Incoming links 1')
    await expect(references).toContainText('This is a link: Ideas.')

    // Asked for again, it is the same page, with nothing added anywhere.
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'About')
    await page.getByRole('button', { name: 'Show welcome', exact: true }).click()
    await lookAround(page)
    await expect(pageTitle(page)).toHaveText('Start here')
    await expect(lines(page)).toHaveText(DESKTOP_LINES)
    expect(await blockCount(page, 'Ideas')).toBe(1)
    await navigateToView(page, 'Pages')
    await expect(page.locator('[data-page-item]').filter({ hasText: 'Start here' })).toHaveCount(1)
    await expect(page.locator('[data-page-item]').filter({ hasText: 'Ideas' })).toHaveCount(1)
  })
})

test.describe('the example page on a phone @boot @pages @mobile', () => {
  const { viewport, hasTouch, isMobile, deviceScaleFactor, userAgent } = devices['iPhone 13']
  test.use({
    viewport,
    hasTouch,
    isMobile,
    deviceScaleFactor,
    userAgent,
    storageState: { cookies: [], origins: [] },
  })

  test('its words are for a finger, not a mouse or a keyboard', async ({ page }) => {
    await lookAround(page)

    await expect(lines(page)).toHaveCount(10)
    await expect(lines(page).nth(2)).toHaveText('This one is due today. Tap the date to change it.')
    await expect(lines(page).nth(4)).toHaveText(
      'Swipe left to move this line out, right to move it back in.',
    )
    await expect(lines(page).nth(8)).toHaveText(
      "Deleted something? Undo is in the toolbar's ⋯, and the Trash keeps it too.",
    )
  })
})
