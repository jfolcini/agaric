import type { Locator, Page } from '@playwright/test'

import {
  activeDialog,
  expect,
  navigateToView,
  openPage,
  pageTitle,
  reopenPage,
  test,
  waitForBoot,
} from './helpers'

/**
 * A page's icon: one emoji, set from the page's ⋮ menu and shown wherever its name is, never as
 * part of the name.
 */

const TITLE = 'Quick Notes'

async function pageAction(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  await page.getByRole('menuitem', { name, exact: true }).click()
}

async function pickEmoji(page: Page, name: string): Promise<void> {
  const picker = activeDialog(page)
  await expect(picker).toHaveAccessibleName('Page icon')
  await picker.getByRole('searchbox', { name: 'Search emoji', exact: true }).fill(name)
  await picker.getByRole('gridcell', { name, exact: true }).click()
  await expect(picker).toHaveCount(0)
}

const icon = (scope: Locator) => scope.locator('[data-page-icon]')
const titleIcon = (page: Page) => page.getByRole('button', { name: 'Change icon', exact: true })
const bookmark = (page: Page) =>
  page.getByTestId('sidebar-bookmarks').getByRole('button', { name: TITLE, exact: true })
const tab = (page: Page) => page.getByRole('tab', { name: TITLE })
const pagesRow = (page: Page) =>
  page.locator('[data-page-section="starred"] [data-page-item]', { hasText: TITLE })

test('an icon set from the page menu stands before the name everywhere, until it is removed @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, TITLE)
  await page.getByRole('button', { name: 'Bookmark this page', exact: true }).click()
  const properties = await page.getByRole('button', { name: /^Properties \d+$/ }).allTextContents()
  // A second tab, so the tab bar shows.
  await page.keyboard.press('Control+t')
  await expect(tab(page).first()).toBeVisible()

  await pageAction(page, 'Set icon…')
  await pickEmoji(page, 'rocket')

  await expect(titleIcon(page)).toHaveText('🚀')
  await expect(pageTitle(page)).toHaveText(TITLE)
  await expect(icon(bookmark(page))).toHaveText('🚀')
  await expect(icon(tab(page).first())).toHaveText('🚀')
  expect(await page.getByRole('button', { name: /^Properties \d+$/ }).allTextContents()).toEqual(
    properties,
  )

  // The icon is a button too: it changes what it shows.
  await titleIcon(page).click()
  await pickEmoji(page, 'seedling')
  await expect(titleIcon(page)).toHaveText('🌱')

  await reopenPage(page, TITLE)
  await expect(titleIcon(page)).toHaveText('🌱')
  await expect(icon(bookmark(page))).toHaveText('🌱')
  await expect(icon(tab(page).first())).toHaveText('🌱')
  await navigateToView(page, 'Pages')
  await expect(icon(pagesRow(page))).toHaveText('🌱')

  await openPage(page, TITLE)
  await pageAction(page, 'Remove icon')
  await expect(titleIcon(page)).toHaveCount(0)
  await expect(page.locator('[data-page-icon]')).toHaveCount(0)
  await reopenPage(page, TITLE)
  await expect(pageTitle(page)).toHaveText(TITLE)
  await expect(page.locator('[data-page-icon]')).toHaveCount(0)
  await navigateToView(page, 'Pages')
  await expect(pagesRow(page)).toBeVisible()
  await expect(page.locator('[data-page-icon]')).toHaveCount(0)
})
