// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  chooseSelectOption,
  expect,
  ipc,
  navigateToView,
  seedBulkPages,
  test,
  typeDate,
  waitForBoot,
} from './helpers'

/**
 * The Pages batch toolbar's Select all, Bookmark / Remove bookmark and Set
 * property. Add tag is in `tags-lifecycle.spec.ts`, Move to space in
 * `space-move-property-loss.spec.ts`, Trash in `pages-browser-happy-paths.spec.ts`.
 * Each action writes every selected page through the backend, so the spec runs
 * on the bridge and reads the pages back after leaving the view.
 *
 * The default "Exclude journal pages" chip stays on, so the seed lists five pages.
 */

const SEEDED_TITLES = [
  'Getting Started',
  'Meeting Notes Template',
  'Meetings',
  'Projects',
  'Quick Notes',
]

const rows = (page: Page): Locator => page.getByRole('grid').locator('[data-page-item]')

const toolbar = (page: Page, count: number): Locator =>
  page.getByRole('toolbar', { name: `${count} selected`, exact: true })

async function reopenPages(page: Page): Promise<void> {
  await navigateToView(page, 'Journal')
  await navigateToView(page, 'Pages')
  await expect(rows(page)).toHaveCount(SEEDED_TITLES.length)
}

interface NativeProps {
  todo_state: string | null
  priority: string | null
  due_date: string | null
}

async function nativeProps(page: Page, blockId: string): Promise<NativeProps> {
  const { todo_state, priority, due_date } = await ipc<NativeProps>(page, 'get_block', { blockId })
  return { todo_state, priority, due_date }
}

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
  await navigateToView(page, 'Pages')
  await expect(rows(page).locator('.page-browser-item-title')).toHaveText(SEEDED_TITLES)
})

test('Select all then Bookmark bookmarks every listed page, and Remove bookmark takes them all off @pages', async ({
  page,
}) => {
  await page.getByTestId(`page-select-${SEED_IDS.PAGE_MEETINGS}`).click()
  await toolbar(page, 1).getByRole('button', { name: 'Select all', exact: true }).click()
  const all = toolbar(page, SEEDED_TITLES.length)
  await expect(all).toBeVisible()
  await all.getByRole('button', { name: 'Bookmark the selected pages', exact: true }).click()
  await expect(all).toHaveCount(0)

  await reopenPages(page)
  for (const row of await rows(page).all()) {
    await expect(row).toHaveAttribute('data-starred', 'true')
  }

  await page.getByTestId(`page-select-${SEED_IDS.PAGE_MEETINGS}`).click()
  await toolbar(page, 1).getByRole('button', { name: 'Select all', exact: true }).click()
  await all
    .getByRole('button', { name: 'Remove the selected pages from bookmarks', exact: true })
    .click()
  await expect(all).toHaveCount(0)

  await reopenPages(page)
  for (const row of await rows(page).all()) {
    await expect(row).toHaveAttribute('data-starred', 'false')
  }
})

test('Set property writes a to-do state, a priority and a due date to every selected page, and Clear removes one @pages', async ({
  page,
}) => {
  const ids = [SEED_IDS.PAGE_MEETINGS, SEED_IDS.PAGE_PROJECTS]
  const setOnBoth = async (property: string, choose: (bar: Locator) => Promise<void>) => {
    for (const id of ids) {
      await page.getByTestId(`page-select-${id}`).click({ modifiers: ['ControlOrMeta'] })
    }
    const bar = toolbar(page, 2)
    await bar.getByRole('button', { name: 'Set property', exact: true }).click()
    await chooseSelectOption(page, 'Choose a property…', property)
    await choose(bar)
    await bar.getByRole('button', { name: 'Set', exact: true }).click()
    await expect(bar).toHaveCount(0)
  }

  await setOnBoth('To-do state', () => chooseSelectOption(page, 'Choose a value…', 'Doing'))
  await setOnBoth('Priority', () => chooseSelectOption(page, 'Choose a value…', 'High'))
  await setOnBoth('Due date', (bar) =>
    typeDate(page, bar.getByLabel('Choose a date'), '2026-03-14'),
  )
  await reopenPages(page)
  for (const id of ids) {
    expect(await nativeProps(page, id)).toEqual({
      todo_state: 'DOING',
      priority: '1',
      due_date: '2026-03-14',
    })
  }
  // The pages left out keep none of it.
  expect(await nativeProps(page, SEED_IDS.PAGE_QUICK_NOTES)).toEqual({
    todo_state: null,
    priority: null,
    due_date: null,
  })

  await setOnBoth('To-do state', () => chooseSelectOption(page, 'Choose a value…', 'Clear'))
  await reopenPages(page)
  for (const id of ids) {
    expect(await nativeProps(page, id)).toEqual({
      todo_state: null,
      priority: '1',
      due_date: '2026-03-14',
    })
  }
})

test('Select all takes every page, loaded or not, and a selected row is filled @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await seedBulkPages(page, 120)
  await navigateToView(page, 'Pages')
  const row = page.locator('[data-page-item]').filter({ hasText: 'Bulk Page 001' })
  const fill = () => row.evaluate((el) => getComputedStyle(el).backgroundColor)
  const plain = await fill()
  await row.hover()
  await expect.poll(fill).not.toBe(plain)
  const hovered = await fill()
  await row.getByText('Bulk Page 001', { exact: true }).click({ modifiers: ['ControlOrMeta'] })
  await page.mouse.move(0, 0)
  await expect.poll(fill).not.toBe(plain)
  expect(await fill()).not.toBe(hovered)

  await page.getByRole('button', { name: 'Select all', exact: true }).click()
  // The seed's five outside the journal, and the 120.
  await expect(page.getByRole('toolbar', { name: '125 selected', exact: true })).toBeVisible()
})
