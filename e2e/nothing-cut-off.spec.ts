/**
 * Nothing is cut off or covered (#8042): what a row, a bar, a title or a sheet
 * shows is whole on a phone, a tablet and a computer. Each test measures where
 * things are drawn, so it runs in the browser.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  expect44,
  ipc,
  openPage,
  openPageMobile,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const { defaultBrowserType: _browser, ...pixel } = devices['Pixel 7']

const seedPage = (page: Page, title: string) =>
  ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SCOPE.space_id,
  })

const seedLine = async (page: Page, parentId: string, content: string) =>
  (
    await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId,
      index: null,
      scope: SCOPE,
      blockId: null,
    })
  ).id

async function boxOf(el: Locator) {
  const box = await el.boundingBox()
  if (!box) throw new Error(`${String(el)} is not on the screen`)
  return { ...box, right: box.x + box.width, bottom: box.y + box.height }
}

const QUAY =
  'The north quay needs new bollards before spring, and the tide tables have to be checked'

test.describe('Incoming links rows @pages', () => {
  /** *Fault lab*'s line refers to the line of *Harbour survey*; its row is what this returns. */
  async function openReferences(page: Page, open: typeof openPage, before: string) {
    const quay = await seedLine(page, await seedPage(page, 'Harbour survey'), QUAY)
    const ref = await seedLine(page, await seedPage(page, 'Fault lab'), `${before} ((${quay}))`)
    await settleBackend(page)
    await open(page, 'Harbour survey')
    await page.getByRole('button', { name: /Referenced by/ }).click()
    const panel = page.getByTestId('linked-references')
    const row = panel.locator(`[data-backlink-item="${ref}"]`)
    await row.scrollIntoViewIfNeeded()
    return { panel, row }
  }

  /** The box round the link the row is listed for, and what of it the row's text clips. */
  async function expectWholeBox(chip: Locator, rowText: Locator) {
    const outline = await chip.evaluate((el) => {
      const { outlineWidth, outlineOffset } = getComputedStyle(el)
      return Number.parseFloat(outlineWidth) + Number.parseFloat(outlineOffset)
    })
    const text = await boxOf(rowText)
    const box = await boxOf(chip)
    expect(box.x - outline, 'left').toBeGreaterThanOrEqual(text.x)
    expect(box.y - outline, 'top').toBeGreaterThanOrEqual(text.y)
    expect(box.right + outline, 'right').toBeLessThanOrEqual(text.right)
    expect(box.bottom + outline, 'bottom').toBeLessThanOrEqual(text.bottom)
  }

  test('on a computer a row shows a link that stands far into its line', async ({ page }) => {
    await waitForBoot(page)
    const { row } = await openReferences(
      page,
      openPage,
      'The harbour master rang about the works that start in March and asked whether we had looked at',
    )
    await expectWholeBox(
      row.locator('.ref-chip-anchor'),
      row.locator('.linked-reference-item-text'),
    )
  })

  test('Outgoing links rows show theirs too', async ({ page }) => {
    await waitForBoot(page)
    const quay = await seedLine(page, await seedPage(page, 'Harbour survey'), QUAY)
    await seedLine(
      page,
      await seedPage(page, 'Fault lab'),
      `The harbour master rang about the works that start in March and asked us to look at ((${quay}))`,
    )
    await settleBackend(page)
    await openPage(page, 'Fault lab')
    const panel = page.getByTestId('outgoing-links')
    await panel.getByRole('button', { name: /Outgoing links/ }).click()
    const row = panel.getByRole('button', { name: /The harbour master rang/ })
    await expectWholeBox(row.locator('.ref-chip-anchor'), row.locator('> span'))
  })

  test.describe('on a small phone', () => {
    test.use({ ...pixel, viewport: { width: 360, height: 740 } })

    test('a row shows its link in a whole box, and a thumb hits it @mobile', async ({ page }) => {
      await waitForBoot(page)
      const { panel, row } = await openReferences(page, openPageMobile, 'Also look at')
      await expectWholeBox(
        row.locator('.ref-chip-anchor'),
        row.locator('.linked-reference-item-text'),
      )
      await expect44(panel.getByRole('link', { name: 'Fault lab' }), 'the page of the group')
      await expect44(panel.getByRole('button', { name: 'Collapse group' }), 'its arrow')
    })

    test('a row of one short line is as tall as every other row @mobile', async ({ page }) => {
      await waitForBoot(page)
      await seedLine(
        page,
        await seedPage(page, 'Fault lab'),
        `See [[${await seedPage(page, 'Harbour survey')}]]`,
      )
      await settleBackend(page)
      await openPageMobile(page, 'Fault lab')
      await page.getByRole('link', { name: 'Harbour survey' }).click()
      const row = page.getByTestId('linked-references').locator('[data-backlink-item]')
      await expect(row).toBeVisible()
      expect((await boxOf(row)).height).toBeGreaterThanOrEqual(44)
    })
  })
})

test.describe('Edit as Markdown on a phone @pages @markdown @mobile', () => {
  test.use(pixel)
  const toolbar = (page: Page) => page.getByTestId('page-source-toolbar')

  async function openMarkdown(page: Page, title: string) {
    await openPageMobile(page, title)
    await page.getByRole('button', { name: 'Page actions', exact: true }).tap()
    await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).tap()
    await expect(page.getByTestId('page-source-editor')).toBeVisible()
  }

  /** *Long source*, forty lines and the first of them `alpha one`, with `text` typed after it. */
  async function typeInLongSource(page: Page, text: string) {
    const id = await seedPage(page, 'Long source')
    for (const line of ['alpha one', ...Array.from({ length: 40 }, (_, i) => `row ${i}`)]) {
      await seedLine(page, id, line)
    }
    await openMarkdown(page, 'Long source')
    await page.getByTestId('page-source-editor').getByText('alpha one').tap()
    await page.keyboard.press('End')
    await page.keyboard.insertText(text)
  }

  test('a refused save says why where you are, above the bar', async ({ page }) => {
    await waitForBoot(page)
    await typeInLongSource(page, '')
    await toolbar(page).getByRole('button', { name: 'New line', exact: true }).tap()
    await page.keyboard.insertText('due_date:: soon')
    await toolbar(page).getByRole('button', { name: 'Save' }).tap()

    const reason = page.getByRole('alert').filter({ hasText: 'cannot be saved' })
    await expect(reason).toBeInViewport({ ratio: 1 })
    expect((await boxOf(reason)).bottom).toBeLessThanOrEqual((await boxOf(toolbar(page))).y + 1)
  })

  test('Save, Cancel and More are whole on the bar before and after a change', async ({ page }) => {
    await waitForBoot(page)
    await typeInLongSource(page, '')
    const names = [/^Save/, 'Cancel', 'New line', 'More']
    const whole = async () => {
      for (const name of names) {
        const button = toolbar(page).getByRole('button', { name, exact: true })
        await expect(button, String(name)).toBeInViewport({ ratio: 1 })
      }
    }
    await whole()
    await page.keyboard.insertText(' and more')
    await expect(toolbar(page).getByRole('button', { name: /^Save/ })).toBeEnabled()
    // Opening Changes counts the change at once, where the buffer waits for a typing pause.
    await page.getByRole('tab', { name: 'Changes' }).tap()
    await expect(page.getByText('alpha one and more').last()).toBeVisible()
    await page.getByRole('tab', { name: 'Edit' }).tap()
    await whole()
  })

  test('Preview gives a dated task its row, the chips below', async ({ page }) => {
    await waitForBoot(page)
    const text = 'Define the spacing and type scale tokens'
    const blockId = await seedLine(page, await seedPage(page, 'Dated task'), text)
    await ipc(page, 'set_todo_state', { blockId, state: 'TODO' })
    await ipc(page, 'set_priority', { blockId, level: '2' })
    await ipc(page, 'set_scheduled_date', { blockId, date: '2026-11-25' })
    await openMarkdown(page, 'Dated task')
    await page.getByRole('tab', { name: 'Preview' }).tap()
    const words = page.getByTestId('page-source-preview-block').getByText(text)
    expect((await boxOf(words)).width).toBeGreaterThan(200)
  })
})
