/**
 * The commands `>` lists (#7604): found by everyday words, each doing what it
 * says. On the mock, which models every call they make.
 */

import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  blurEditors,
  expect,
  expectViewLoaded,
  ipc,
  navigateToView,
  openPage,
  pageTitle,
  test,
  waitForBoot,
} from './helpers'

async function newPage(page: Page, title: string): Promise<string> {
  return ipc(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
}

/** Open the palette, type `query`, and run the first row, which must be `name`. */
async function runCommand(page: Page, query: string, name: string): Promise<void> {
  await page.keyboard.press('Control+k')
  const input = page.getByTestId('command-palette-input')
  await expect(input).toBeFocused()
  await input.fill(query)
  await expect(page.getByRole('option', { name, exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await page.keyboard.press('Enter')
  await expect(input).toHaveCount(0)
}

test.describe('palette commands @search @settings @journal', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Pages')
  })

  test('>dark finds the theme', async ({ page }) => {
    await runCommand(page, '>dark', 'Toggle theme')
    await expect(page.locator('html')).toHaveClass(/dark/)
  })

  test('>agenda opens the Agenda', async ({ page }) => {
    await runCommand(page, '>agenda', 'Open Agenda')
    await expect(
      page.locator('[data-slot="sidebar"]').getByRole('button', { name: 'Agenda', exact: true }),
    ).toHaveAttribute('aria-current', 'page')
  })

  test('>work switches to the space Work', async ({ page }) => {
    await runCommand(page, '>work', 'Switch to space “Work”')
    await expect(page.getByRole('combobox', { name: /space/i })).toContainText('Work')
  })

  test('>appearance opens that section of Settings', async ({ page }) => {
    await runCommand(page, '>appearance', 'Settings › Appearance')
    await expect(page.getByRole('tab', { name: 'Appearance', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  test('>sync now with no device paired offers to pair one', async ({ page }) => {
    await runCommand(page, '>sync now', 'Sync now')
    await expect(page.getByRole('alertdialog', { name: 'No devices paired' })).toBeVisible()
  })

  test('>bookmark keeps the page on screen in Bookmarks, and takes it out again', async ({
    page,
  }) => {
    const bookmark = page.getByTestId('sidebar-bookmarks').getByText('Meetings', { exact: true })
    await openPage(page, 'Meetings')
    await runCommand(page, '>bookmark', 'Bookmark this page')
    await expect(bookmark).toBeVisible()

    await navigateToView(page, 'Trash')
    await expectViewLoaded(page, 'Trash')
    await bookmark.click()
    await expect(pageTitle(page)).toHaveText('Meetings')
    await runCommand(page, '>bookmark', 'Remove this page from bookmarks')
    await expect(bookmark).toHaveCount(0)
  })

  test('>rename types in the title, and >delete page asks first, with the focus in its dialog', async ({
    page,
  }) => {
    const id = await newPage(page, 'Draft')
    await openPage(page, 'Draft')
    // In a block Ctrl+K makes a link.
    await blurEditors(page)
    await runCommand(page, '>rename', 'Rename page')
    await expect(pageTitle(page)).toBeFocused()
    await page.keyboard.type(' two')
    await page.keyboard.press('Enter')
    await expect
      .poll(async () => (await ipc(page, 'get_block', { blockId: id })) as { content: string })
      .toMatchObject({ content: 'Draft two' })

    await blurEditors(page)
    await runCommand(page, '>delete page', 'Move to Trash')
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toBeVisible()
    await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  })

  test('settings, without >, runs the command above a page with the word in it, below a page of that name', async ({
    page,
  }) => {
    await newPage(page, 'My settings notes')
    await runCommand(page, 'settings', 'Open Settings')
    await expectViewLoaded(page, 'Settings')

    await newPage(page, 'Settings')
    await runCommand(page, 'settings', 'Settings')
    await expect(pageTitle(page)).toHaveText('Settings')
  })

  test('tomorrow opens tomorrow in the Journal and makes no page of that name', async ({
    page,
  }) => {
    const [label, iso] = await page.evaluate(() => {
      const day = new Date()
      day.setDate(day.getDate() + 1)
      const pad = (n: number) => String(n).padStart(2, '0')
      return [
        day.toLocaleDateString('en-US', {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        }),
        `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`,
      ] as const
    })
    await runCommand(page, 'tomorrow', label)
    await page.getByRole('button', { name: 'Add your first block' }).click()

    const scope = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
    await expect
      .poll(() => ipc(page, 'get_journal_page_by_date', { date: iso, scope }))
      .not.toBeNull()
    const named = await ipc<{ page_id: string | null }>(page, 'resolve_page_title', {
      title: 'tomorrow',
      scope,
    })
    expect(named.page_id).toBeNull()
  })
})
