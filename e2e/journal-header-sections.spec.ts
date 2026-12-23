/**
 * E2E — the journal's header, section counts and Agenda controls (#7040 P1,
 * D1, P3). On a touch phone the view switch says its mode in a word, and the
 * day's delete is a row of its ⋮ menu that asks first. On a desktop every
 * section header reads its label, then its number in the muted count tone; a
 * week's empty day keeps its "+" beside its date; and the Agenda is called
 * Agenda in the sidebar, the tab and the title. One View button holds the
 * Agenda's Group by and Sort by, a bottom sheet on a phone.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  activeSheet,
  closePageProperties,
  expect,
  ipc,
  navigateToView,
  openPagePropertiesFromMenu,
  test,
  waitForBoot,
} from './helpers'

const pixel = devices['Pixel 7']
const PHONE = {
  viewport: { width: 412, height: 915 },
  userAgent: pixel.userAgent,
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 2,
}

/** The app shell's header; a view's own title is a `header` too. */
const appHeader = (page: Page): Locator => page.locator('header').first()

const viewSwitch = (page: Page): Locator =>
  appHeader(page).getByRole('button', { name: /^Journal view mode/ })

async function pickMode(page: Page, mode: string): Promise<void> {
  await viewSwitch(page).click()
  await activePopover(page).getByRole('button', { name: mode, exact: true }).click()
}

/** A section header's count: the metadata badge after its label, holding a number. */
function countOf(header: Locator): Locator {
  return header.locator('[data-slot="badge"][data-variant="metadata"]')
}

test.describe('journal on a phone @journal @mobile @pages', () => {
  test.use(PHONE)

  test('the view switch says its mode in a word', async ({ page }) => {
    await waitForBoot(page)
    await expect(viewSwitch(page)).toHaveText('Day', { useInnerText: true })
    await pickMode(page, 'Agenda')
    await expect(viewSwitch(page)).toHaveText('Agenda', { useInnerText: true })
    // The switch names the mode; no second label beside it repeats it.
    const header = appHeader(page)
    await expect(header.getByText('Agenda', { exact: true }).filter({ visible: true })).toHaveCount(
      1,
    )
    await expect(header.getByText('Tasks', { exact: true }).filter({ visible: true })).toHaveCount(
      0,
    )
  })

  test('the day’s delete is a row of its ⋮ menu that asks first', async ({ page }) => {
    await waitForBoot(page)
    const day = page.locator('section[id^="journal-"]').first()
    await expect(day.getByRole('button', { name: 'Delete page', exact: true })).toHaveCount(0)

    const more = day.getByRole('button', { name: 'Page actions', exact: true })
    await more.click()
    await activeSheet(page)
      .getByRole('menu', { name: 'Page actions' })
      .getByRole('menuitem', { name: 'Delete page' })
      .click()
    const confirm = activeSheet(page)
    await expect(confirm).toContainText(/Move “.+” to the Trash\?/)
    await confirm.getByRole('button', { name: 'Cancel', exact: true }).click()

    await expect(confirm).toHaveCount(0)
    await expect(more).toBeFocused()
    await expect(page.getByText('Morning standup notes go here')).toBeVisible()
  })

  test('the day’s bookmark sits in its checkboxes’ column, its ⋮ on the right content edge', async ({
    page,
  }) => {
    await waitForBoot(page)
    const day = page.locator('section[id^="journal-"]').first()
    // A column is a centre line, as the icons and the checkbox differ in width;
    // unrounded, so a sub-pixel offset fails too.
    const centreX = async (el: Locator) => {
      const b = await el.boundingBox()
      if (b == null) throw new Error('no box')
      return b.x + b.width / 2
    }
    const icon = (button: Locator) => button.locator('svg').first()

    expect(
      await centreX(icon(day.getByRole('button', { name: 'Bookmark this page', exact: true }))),
    ).toBe(await centreX(day.getByTestId('task-checkbox-todo').first()))
    const more = await icon(
      day.getByRole('button', { name: 'Page actions', exact: true }),
    ).boundingBox()
    if (more == null) throw new Error('no box')
    // The view's 16 px gutter.
    expect(more.x + more.width).toBe((page.viewportSize()?.width ?? 0) - 16)
  })

  test('one View button opens Group by and Sort by in a sheet', async ({ page }) => {
    await waitForBoot(page)
    await pickMode(page, 'Agenda')
    await page.getByRole('button', { name: 'View', exact: true }).click()
    const sheet = activeSheet(page)
    await expect(sheet.getByRole('list', { name: 'Group by' })).toBeVisible()
    await expect(sheet.getByRole('list', { name: 'Sort by' })).toBeVisible()
  })
})

test.describe('journal on a desktop @journal @pages', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('each section header reads its label, then its number in the count tone', async ({
    page,
  }) => {
    await waitForBoot(page)
    const due = page.getByTestId('due-panel')
    // The Due panel's counts are on today's tabs, not its header.
    await expect(page.getByTestId('due-panel-header')).toHaveText('Tasks')
    const overdue = due.getByRole('tab', { name: /^Overdue/ })
    await expect(overdue).toHaveText(/^Overdue \d+$/)
    await expect(countOf(overdue)).toHaveText(/^\d+$/)
    const done = page.locator('.done-panel-header')
    await expect(done).toHaveText(/^Completed \d+$/)
    await expect(countOf(done)).toHaveText(/^\d+$/)
  })

  // The Day view's title row works like a page's.
  test('the day’s title row holds its switch, bookmark and menu, the toolbar beneath it', async ({
    page,
  }) => {
    await waitForBoot(page)
    const header = page.locator('.journal-page-header')
    const title = header.getByRole('heading', { level: 1 })
    await expect(title).toBeVisible()
    await expect(header.getByRole('radiogroup', { name: 'Editing mode' })).toBeVisible()
    await expect(header.getByRole('button', { name: 'Bookmark this page' })).toBeVisible()
    const menu = header.getByRole('button', { name: 'Page actions' })
    await expect(page.getByRole('button', { name: 'Delete page', exact: true })).toHaveCount(0)
    const titleBox = await title.boundingBox()
    const menuBox = await menu.boundingBox()
    expect(Math.abs((menuBox?.y ?? 0) - (titleBox?.y ?? 0)), 'one row').toBeLessThan(
      titleBox?.height ?? 0,
    )

    await page.locator('[data-testid="block-static"]').first().click()
    const bar = page.getByTestId('formatting-toolbar')
    await expect(bar).toBeVisible()
    const headerBox = await header.boundingBox()
    expect((await bar.boundingBox())?.y, 'toolbar beneath the title row').toBeGreaterThanOrEqual(
      (headerBox?.y ?? 0) + (headerBox?.height ?? 0),
    )

    await page.keyboard.press('Escape')
    await menu.click()
    await expect(page.getByRole('menuitem', { name: 'Properties…' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Delete page' })).toBeVisible()
  })

  test('the day’s ⋮ › Properties… opens the day page’s properties, and a value added there is kept', async ({
    page,
  }) => {
    await waitForBoot(page)
    const properties = await openPagePropertiesFromMenu(page)
    await properties.getByRole('button', { name: 'Add property', exact: true }).click()
    await activePopover(page).getByRole('button', { name: 'Reviewer text', exact: true }).click()
    const reviewer = page.getByRole('textbox', { name: 'reviewer value', exact: true })
    await reviewer.fill('Ana')
    await reviewer.press('Enter')
    await expect
      .poll(async () =>
        (
          await ipc<Array<{ key: string; value_text: string | null }>>(page, 'get_properties', {
            blockId: SEED_IDS.PAGE_DAILY,
          })
        ).map((row) => [row.key, row.value_text]),
      )
      .toEqual([['reviewer', 'Ana']])

    await closePageProperties(page)
    await navigateToView(page, 'Pages')
    await navigateToView(page, 'Journal')
    await openPagePropertiesFromMenu(page)
    await expect(reviewer).toHaveValue('Ana')
  })

  test('a week’s empty day keeps its + beside its date', async ({ page }) => {
    await waitForBoot(page)
    await page.getByRole('tab', { name: 'Weekly view' }).click()
    // A day with blocks has its own "Add block" under them, and today has the
    // seeded blocks, so the empty day is found by what it says to a screen reader.
    const emptyDay = page.locator('section').filter({ hasText: 'Nothing written on ' }).first()
    const add = emptyDay.getByRole('button', { name: 'Add block', exact: true })
    await expect(add).toBeVisible()
    // Measured from what precedes the + in its row: the date, or the day's Due
    // and Scheduled counts when it has tasks.
    const gap = await add.evaluate((el) => {
      const row = [...(el.parentElement?.children ?? [])]
      const before = row.slice(0, row.indexOf(el)).filter((c) => !c.classList.contains('sr-only'))
      const right = Math.max(...before.map((c) => c.getBoundingClientRect().right))
      return el.getBoundingClientRect().left - right
    })
    expect(gap).toBeLessThan(48)
  })

  test('the Agenda is called Agenda in the sidebar, the tab and the title', async ({ page }) => {
    await waitForBoot(page)
    const sidebar = page.locator('[data-slot="sidebar"]')
    await sidebar.getByRole('button', { name: 'Agenda', exact: true }).click()
    await expect(sidebar.getByRole('button', { name: 'Agenda', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await expect(page.getByRole('tab', { name: 'Agenda view' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Agenda')
    await expect(page.getByTestId('agenda-group-header').first()).toHaveText(/^.+ \d+$/)
    await expect(countOf(page.getByTestId('agenda-group-header').first())).toHaveText(/^\d+$/)
  })

  test('one View button opens Group by and Sort by', async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Agenda')
    await page.getByRole('button', { name: 'View', exact: true }).click()
    await page.getByRole('list', { name: 'Group by' }).getByText('State', { exact: true }).click()
    await page.getByRole('list', { name: 'Sort by' }).getByText('Priority', { exact: true }).click()
    await expect(
      page.getByRole('list', { name: 'Group by' }).getByRole('button', { name: 'State' }),
    ).toHaveAttribute('aria-current', 'true')
    await expect(
      page.getByRole('list', { name: 'Sort by' }).getByRole('button', { name: 'Priority' }),
    ).toHaveAttribute('aria-current', 'true')
    await expect(page.getByTestId('agenda-group-header')).toHaveText([/^DOING \d+$/, /^TODO \d+$/])
    // The two chips it replaces are gone.
    await expect(page.getByRole('button', { name: 'Group by', exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('list', { name: 'Sort by' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'View', exact: true })).toBeFocused()
  })
})
