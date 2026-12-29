// @real-backend
/**
 * E2E — going to a page by the palette, as fast as one types: Enter opens the page of the text
 * typed, and the row it opens is the one that is lit. On the real backend, whose search returns the
 * newest matching pages first and gives up after some, as the mock's does not.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  expectViewLoaded,
  ipc,
  navigateToView,
  openPage,
  pageTitle,
  setMockLatency,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

const palette = (page: Page): Locator => page.getByTestId('command-palette')
const input = (page: Page): Locator => page.getByTestId('command-palette-input')
const rows = (page: Page): Locator => palette(page).locator('[cmdk-item]')
const lit = (page: Page): Locator => rows(page).and(page.locator('[aria-selected="true"]'))

async function seedPages(page: Page, titles: string[]): Promise<string[]> {
  const ids: string[] = []
  for (const content of titles) {
    ids.push(
      await ipc<string>(page, 'create_page_in_space', {
        parentId: null,
        content,
        spaceId: SEED_IDS.SPACE_PERSONAL,
      }),
    )
  }
  await settleBackend(page)
  return ids
}

/** Pages whose titles hold "hr", none of them as a word. */
const YEAR = Array.from({ length: 60 }, (_, i) => `Three notes on Chris ${i + 1}`)

async function openPalette(page: Page, key = 'Control+k'): Promise<void> {
  await page.keyboard.press(key)
  await expect(input(page)).toBeFocused()
}

test.describe('switching pages with the palette @search @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Pages')
    await expectViewLoaded(page, 'Pages')
  })

  test('a quick Enter opens what was typed, first and after another search', async ({ page }) => {
    await seedPages(page, ['Roadmap', 'Recipes'])
    await openPalette(page)
    await page.keyboard.type('Roadmap')
    await page.keyboard.press('Enter')
    await expect(pageTitle(page)).toHaveText('Roadmap')

    await openPalette(page, 'Control+o')
    await input(page).fill('Roadmap')
    await expect(lit(page)).toContainText('Roadmap')
    await page.keyboard.press('Control+a')
    await page.keyboard.type('Recipes')
    await page.keyboard.press('Enter')
    await expect(pageTitle(page)).toHaveText('Recipes')
  })

  test('a page is found by two letters among sixty newer ones, and by its alias', async ({
    page,
  }) => {
    const [, gifts] = await seedPages(page, ['HR', 'Christmas presents', ...YEAR])
    await ipc(page, 'set_page_aliases', { pageId: gifts, aliases: ['Xmas'] })
    await openPalette(page)
    await input(page).fill('hr')
    await expect(lit(page)).toHaveText(/^HR/)
    await input(page).fill('xmas')
    await expect(lit(page)).toContainText('Christmas presents')
    await expect(lit(page)).toContainText('alias: Xmas')
  })

  test('Ctrl+O and Enter go back and forth between two pages', async ({ page }) => {
    await seedPages(page, ['Roadmap', 'Recipes'])
    await openPage(page, 'Roadmap')
    await openPage(page, 'Recipes')
    for (const title of ['Roadmap', 'Recipes']) {
      await openPalette(page, 'Control+o')
      await page.keyboard.press('Enter')
      await expect(pageTitle(page)).toHaveText(title)
    }
  })

  test('"theme" opens the page after Ctrl+O and runs the command after Ctrl+K', async ({
    page,
  }) => {
    await seedPages(page, ['Paris theme parks'])
    await openPalette(page, 'Control+o')
    await input(page).fill('theme')
    await expect(lit(page)).toContainText('Paris theme parks')
    await page.keyboard.press('Escape')
    await openPalette(page)
    await input(page).fill('theme')
    await expect(lit(page)).toContainText('Toggle theme')
    await expect(rows(page).filter({ hasText: 'Paris theme parks' })).toBeVisible()
  })

  test('the row the arrow keys light stays in view', async ({ page }) => {
    await openPalette(page)
    await input(page).fill('>')
    await expect(rows(page).nth(25)).toBeAttached()
    for (let i = 0; i < 22; i += 1) await page.keyboard.press('ArrowDown')
    await expect(lit(page)).toBeInViewport({ ratio: 0.9 })
  })

  test('over Quick capture the palette takes the typing, and keeps it past a click beside its field', async ({
    page,
  }) => {
    await openPalette(page)
    await input(page).fill('>quick capture')
    await page.keyboard.press('Enter')
    const capture = page.getByRole('textbox', { name: 'Quick capture content' })
    await expect(capture).toBeFocused()
    await openPalette(page)
    await page.keyboard.type('Quick')
    await expect(input(page)).toHaveValue('Quick')
    await palette(page).getByText('> commands', { exact: false }).first().click()
    await page.keyboard.type(' Notes')
    await expect(input(page)).toHaveValue('Quick Notes')
  })

  test('"backup" opens Settings on that row', async ({ page }) => {
    await openPalette(page)
    await input(page).fill('backup')
    await expect(lit(page)).toContainText('Settings › ')
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-slot="setting-row"][data-landed]')).toBeInViewport()
  })

  // `@mock-only`: the late answers come from the mock's `__setMockLatency`.
  test(
    'the recent pages, the found rows and the height stay while an answer is on its way',
    { tag: '@mock-only' },
    async ({ page }) => {
      await seedPages(page, ['Roadmap', 'Recipes'])
      await openPage(page, 'Roadmap')
      await openPage(page, 'Recipes')
      await openPalette(page, 'Control+o')
      const recent = rows(page).filter({ hasText: 'Roadmap' })
      const searching = page.getByTestId('palette-loading-status')
      // Not the box on screen, which grows while the palette opens.
      const height = () => palette(page).evaluate((el) => (el as HTMLElement).offsetHeight)
      const atOpen = await height()

      await setMockLatency(page, 500)
      await page.keyboard.type('Getting')
      await expect(searching).toHaveText('Searching…')
      await expect(recent).toBeVisible()
      expect(await height()).toBe(atOpen)

      await expect(rows(page).first()).toContainText('Getting Started')
      const answered = await height()
      await page.keyboard.type(' S')
      await expect(searching).toHaveText('Searching…')
      await expect(page.getByTestId('palette-escalation-footer')).toBeVisible()
      expect(await height()).toBe(answered)
    },
  )
})
