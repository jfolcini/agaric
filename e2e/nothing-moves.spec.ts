/**
 * Nothing moves or comes up under the pointer (#8036): picking rows, a message, a dialog, a tip or
 * a link leaves what the next press is aimed at where it was. Each test measures where things are
 * drawn, or presses by hand, so it runs in the browser.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeAlertDialog,
  activeDialog,
  afterFrame,
  expect,
  expect44,
  getInvokeCalls,
  installIpcRecorder,
  ipc,
  navigateToView,
  openPage,
  openPageMobile,
  seedBulkPages,
  settleBackend,
  switchToSpace,
  test,
  waitForBoot,
} from './helpers'

const SPACE = SEED_IDS.SPACE_PERSONAL
const { defaultBrowserType: _browser, ...pixel } = devices['Pixel 7']

async function seedLines(page: Page, parentId: string, lines: readonly string[]) {
  for (const content of lines)
    await ipc(page, 'create_block', {
      blockType: 'content',
      content,
      parentId,
      index: null,
      scope: { kind: 'active', space_id: SPACE },
      blockId: null,
    })
}

const createPage = (page: Page, content: string) =>
  ipc<string>(page, 'create_page_in_space', { parentId: null, content, spaceId: SPACE })

/** `YYYY-MM-DD`, `back` days ago. */
function dayBack(back: number): string {
  const day = new Date()
  day.setDate(day.getDate() - back)
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()]
    .map((n) => String(n).padStart(2, '0'))
    .join('-')
}

/** A page of `lines`, open. */
async function openLines(page: Page, title: string, lines: readonly string[], open = openPage) {
  await seedLines(page, await createPage(page, title), lines)
  await settleBackend(page)
  await open(page, title)
}

const LINES = Array.from({ length: 40 }, (_, i) => `line ${i}`)

async function boxOf(el: Locator) {
  const box = await el.boundingBox()
  if (!box) throw new Error(`${String(el)} is not on the screen`)
  return { ...box, right: box.x + box.width, bottom: box.y + box.height }
}

const line = (page: Page, text: string) => page.getByText(text, { exact: true })
const tick = (page: Page, text: string) =>
  line(page, text).click({ modifiers: ['ControlOrMeta'], position: { x: 6, y: 6 } })
async function deleteLine(page: Page, text: string) {
  await line(page, text).click({ position: { x: 6, y: 6 } })
  await expect(page.locator('.ProseMirror')).toBeFocused()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Delete')
}
const blockBar = (page: Page) => page.getByTestId('batch-toolbar')
const selectionBar = (page: Page) => page.getByRole('toolbar', { name: / selected$/ })
const toast = (page: Page) => page.locator('[data-sonner-toast]').first()

/** The second press of a double click, where the pointer is. */
async function secondPress(page: Page) {
  await page.mouse.down({ clickCount: 2 })
  await page.mouse.up({ clickCount: 2 })
}

/** The message where it comes to rest. */
async function restingToast(page: Page) {
  await expect(toast(page)).toHaveAttribute('data-mounted', 'true')
  await toast(page).evaluate((el) =>
    Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)),
  )
  return boxOf(toast(page))
}

test.describe('The bar for picked rows @editor @pages', () => {
  test('ticking blocks moves none of them, and the bar floats at the foot', async ({ page }) => {
    await waitForBoot(page)
    await openLines(page, 'Bar', LINES.slice(0, 5))
    const before = await boxOf(line(page, 'line 3'))
    await tick(page, 'line 1')
    await tick(page, 'line 2')
    await expect(blockBar(page)).toContainText('2 selected')
    expect(await boxOf(line(page, 'line 3'))).toEqual(before)
    const foot = page.viewportSize()?.height ?? 0
    expect(foot - (await boxOf(blockBar(page))).bottom).toBeLessThan(40)
  })

  test('the last block of a long page scrolls clear of the bar', async ({ page }) => {
    await waitForBoot(page)
    await openLines(page, 'Bar', LINES)
    await tick(page, 'line 1')
    await tick(page, 'line 2')
    await expect(blockBar(page)).toBeVisible()
    await page.locator('#main-content').evaluate((el) => el.scrollTo(0, el.scrollHeight))
    expect((await boxOf(line(page, 'line 39'))).bottom).toBeLessThan(
      (await boxOf(blockBar(page))).y,
    )
  })

  test('the bar and a message do not lie on each other', async ({ page }) => {
    await waitForBoot(page)
    await openLines(page, 'Bar', LINES)
    await tick(page, 'line 1')
    await tick(page, 'line 2')
    await blockBar(page).getByRole('button', { name: 'State', exact: true }).click()
    await page.getByRole('button', { name: 'TODO', exact: true }).click()
    await expect(toast(page)).toHaveText('Set 2 blocks to TODO')
    expect((await restingToast(page)).bottom).toBeLessThan((await boxOf(blockBar(page))).y)
  })

  test('blocks ticked on two days of the Stream have one bar, which acts on both', async ({
    page,
  }) => {
    await waitForBoot(page)
    const days = [dayBack(0), dayBack(1)]
    for (const date of days) {
      const day = await createPage(page, date)
      await seedLines(page, day, [`first of ${date}`, `second of ${date}`])
    }
    await settleBackend(page)
    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: 'Stream view' }).click()
    for (const date of days) await tick(page, `first of ${date}`)

    await expect(blockBar(page)).toHaveCount(1)
    await expect(blockBar(page)).toContainText('2 selected')
    await blockBar(page).getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(activeAlertDialog(page)).toContainText('Move 2 blocks to the Trash?')
    await activeAlertDialog(page).getByRole('button', { name: 'Move to Trash' }).click()
    for (const date of days) await expect(line(page, `first of ${date}`)).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+z')
    for (const date of days) await expect(line(page, `first of ${date}`)).toBeVisible()
  })

  test('selecting a page leaves the rest of the list where it was', async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Pages')
    const list = page.getByRole('grid')
    const second = await boxOf(list.getByText('Projects', { exact: true }))
    await list.getByText('Meetings', { exact: true }).click({ modifiers: ['ControlOrMeta'] })
    await expect(selectionBar(page)).toBeVisible()
    expect(await boxOf(list.getByText('Projects', { exact: true }))).toEqual(second)
    expect((await boxOf(list)).bottom).toBeLessThan((await boxOf(selectionBar(page))).y)
  })

  test('the last page of a long list scrolls clear of the bar', async ({ page }) => {
    await waitForBoot(page)
    await seedBulkPages(page, 60)
    await navigateToView(page, 'Pages')
    const list = page.getByRole('grid')
    await list.getByText('Bulk Page 001', { exact: true }).click({ modifiers: ['ControlOrMeta'] })
    await expect(selectionBar(page)).toBeVisible()
    expect((await boxOf(list)).bottom).toBeLessThan((await boxOf(selectionBar(page))).y)
  })

  for (const view of ['Trash', 'History'] as const) {
    test(`a double click in ${view} ticks no other row`, async ({ page }) => {
      await waitForBoot(page)
      await openLines(page, 'Bin', LINES)
      for (const text of ['line 1', 'line 2', 'line 3']) {
        await deleteLine(page, text)
        await expect(line(page, text)).toHaveCount(0)
      }
      await navigateToView(page, view)
      const rows = page.getByRole('grid').getByRole('row')
      const at = await boxOf(rows.nth(1))
      const [x, y] = [at.x + at.width / 2, at.y + at.height / 2]
      await page.mouse.click(x, y)
      await expect(selectionBar(page)).toBeVisible()
      expect(await boxOf(rows.nth(1))).toEqual(at)
      await secondPress(page)
      await expect(rows.nth(0)).not.toHaveAttribute('aria-selected', 'true')
    })
  }

  test('a double click on a row at the foot presses nothing in the bar', async ({ page }) => {
    await waitForBoot(page)
    await seedBulkPages(page, 60)
    await navigateToView(page, 'Pages')
    const first = page.getByRole('grid').getByText('Bulk Page 001', { exact: true })
    await first.click({ modifiers: ['ControlOrMeta'] })
    const trash = await boxOf(page.getByTestId('page-batch-trash-btn'))
    await first.click({ modifiers: ['ControlOrMeta'] })
    await expect(selectionBar(page)).toHaveCount(0)

    const [x, y] = [trash.x + trash.width / 2, trash.y + trash.height / 2]
    await page.keyboard.down('ControlOrMeta')
    await page.mouse.click(x, y)
    await expect(selectionBar(page)).toBeVisible()
    await secondPress(page)
    await page.keyboard.up('ControlOrMeta')
    await expect(activeAlertDialog(page)).toHaveCount(0)
    await expect(selectionBar(page)).toHaveAccessibleName('1 selected')
  })
})

test.describe('Links and dialogs @editor @pages', () => {
  test('selecting words of a web link opens the line, and a double click opens it once', async ({
    page,
  }) => {
    await waitForBoot(page)
    await openLines(page, 'Links', ['see the [link to the docs](https://example.com) for more'])
    await installIpcRecorder(page)
    const opened = () => getInvokeCalls(page, 'plugin:opener|open_url')
    const link = await boxOf(page.getByRole('link', { name: /link to the docs/ }).first())
    const y = link.y + link.height / 2

    await page.mouse.move(link.x + 10, y)
    await page.mouse.down()
    await page.mouse.move(link.x + 60, y, { steps: 10 })
    await page.mouse.up()
    await expect(page.locator('.ProseMirror')).toBeFocused()
    expect(await opened()).toEqual([])
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    await page.mouse.dblclick(link.x + 40, y)
    await expect.poll(async () => (await opened()).length).toBe(1)
  })

  test('a double click on New page leaves its dialog open, ready to type in', async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Pages')
    await page.getByRole('main').getByRole('button', { name: 'New page', exact: true }).hover()
    await page.mouse.down()
    await page.mouse.up()
    await expect(activeDialog(page)).toBeVisible()
    await secondPress(page)
    const field = activeDialog(page).getByRole('textbox').first()
    await expect(field).toBeFocused()
    await page.keyboard.type('Boats')
    await expect(field).toHaveValue('Boats')
  })
})

test('a picked space leaves no tip over the rows under it @spaces', async ({ page }) => {
  await waitForBoot(page)
  await switchToSpace(page, 'Work')
  // To a day with blocks: an empty one takes the focus the picker gives back.
  await switchToSpace(page, 'Personal')
  await page.mouse.move(700, 500)
  await expect(page.getByRole('combobox', { name: 'Switch space', exact: true })).toBeFocused()
  await afterFrame(page)
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveCount(0)
})

test('Alt+T only goes to today, and F8 goes to the message @journal', async ({ page }) => {
  await waitForBoot(page)
  await seedLines(page, await createPage(page, dayBack(1)), ['of yesterday', 'more of it'])
  await seedLines(page, await createPage(page, dayBack(0)), ['of today'])
  await settleBackend(page)
  await navigateToView(page, 'Journal')
  await page.keyboard.press('Alt+ArrowLeft')
  await deleteLine(page, 'of yesterday')
  await expect(toast(page)).toBeVisible()

  await page.keyboard.press('Alt+t')
  const toaster = page.locator('[data-sonner-toaster]')
  await expect(line(page, 'of today')).toBeVisible()
  await expect(toaster).not.toBeFocused()
  await page.keyboard.press('F8')
  await expect(toaster).toBeFocused()
  // The message, its ×, then its button.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab')
  await expect(toast(page).getByRole('button', { name: 'Undo' })).toBeFocused()
})

test.describe('On a phone @mobile @editor @pages', () => {
  test.use(pixel)

  test('the bar for picked blocks stands at the foot of a short page too', async ({ page }) => {
    await waitForBoot(page)
    await openLines(page, 'Bar', LINES.slice(0, 5), openPageMobile)
    const { y } = await boxOf(line(page, 'line 3'))
    await tick(page, 'line 1')
    await expect(blockBar(page)).toBeVisible()
    // The boxes to tick in come in beside the lines, not between them.
    expect((await boxOf(line(page, 'line 3'))).y).toBe(y)
    expect((await boxOf(blockBar(page))).bottom).toBe(page.viewportSize()?.height)
  })

  test('a task made from the toolbar says nothing over the Format buttons', async ({ page }) => {
    await waitForBoot(page)
    await openLines(page, 'Task', ['alpha beta gamma', 'second line'], openPageMobile)
    await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
    await page.getByRole('menuitem', { name: 'Edit as page', exact: true }).tap()
    // The keyboard takes the rest of the window.
    await page.setViewportSize({ width: pixel.viewport.width, height: 519 })
    await line(page, 'alpha beta gamma').tap()
    const bar = page.getByTestId('formatting-toolbar')
    await bar.getByRole('button', { name: 'Make this a task', exact: true }).tap()
    await bar.getByRole('button', { name: 'Format', exact: true }).tap()
    await page.getByRole('button', { name: /^Bold/ }).tap({ timeout: 2000 })
    await expect(toast(page)).toHaveCount(0)
  })

  test('Undo in a message takes every tap on it', async ({ page }) => {
    await waitForBoot(page)
    await openLines(page, 'Undo', LINES.slice(0, 5), openPageMobile)
    await tick(page, 'line 1')
    await blockBar(page).getByRole('button', { name: 'Delete', exact: true }).tap()
    await page.getByRole('button', { name: 'Move to Trash' }).tap()
    await expect(line(page, 'line 1')).toHaveCount(0)
    const undo = toast(page).getByRole('button', { name: 'Undo' })
    await restingToast(page)
    await expect44(undo, 'Undo')
    await expect44(toast(page).getByRole('button', { name: 'Close toast' }), 'Close')
    const { right, y, height } = await boxOf(undo)
    await page.touchscreen.tap(right - 1, y + height / 2)
    await expect(line(page, 'line 1')).toBeVisible()
  })
})
