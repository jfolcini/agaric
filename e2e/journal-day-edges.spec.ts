/**
 * The journal day's two left edges (#7590): what leads a line in the panels
 * under the notes (a chevron, a tab, a group's name, a checkbox) starts where
 * the notes' text does, and what follows it (a section's name, a task's text)
 * where a task's text does in the notes. Measured, at the widths and font sizes
 * that move the column and the checkbox. In a wide window the tasks stand in a
 * column of their own beside the notes, on the same two edges from its start.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, navigateToView, seedSearchBlocks, test, waitForBoot } from './helpers'

/** The left and right ends of the first visible text in `loc`. */
async function textEnds(loc: Locator): Promise<{ left: number; right: number }> {
  return await loc.first().evaluate((root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim() || node.parentElement?.closest('.sr-only')) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const rect = range.getBoundingClientRect()
      if (rect.width > 0) return { left: rect.left, right: rect.right }
    }
    throw new Error('no visible text')
  })
}

async function ends(loc: Locator): Promise<{ left: number; right: number }> {
  const box = await loc.first().boundingBox()
  if (box === null) throw new Error(`not laid out: ${loc.toString()}`)
  return { left: box.x, right: box.x + box.width }
}

/** Every item of `found` within 1 px of `edge`; the names of the ones that are not, in the failure. */
function expectOn(edge: number, found: Record<string, number>): void {
  const off = Object.entries(found)
    .filter(([, x]) => Math.abs(x - edge) > 1)
    .map(([name, x]) => `${name} ${(x - edge).toFixed(1)}`)
  expect(off, `px off the edge at ${edge}`).toEqual([])
}

const panel = (page: Page) => page.getByTestId('due-panel')
const chevron = (header: Locator) => header.locator('[data-slot="chevron-toggle"]')

async function seedDay(page: Page): Promise<void> {
  // A chevron measured while it turns has a wider box.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await seedSearchBlocks(page, [
    { content: 'Plain note text', parentId: SEED_IDS.PAGE_DAILY },
    { content: 'Task in the notes', parentId: SEED_IDS.PAGE_DAILY, todo: 'TODO' },
    { content: `See [[${SEED_IDS.PAGE_MEETINGS}]]`, parentId: SEED_IDS.PAGE_DAILY },
    { content: `Written up in [[${SEED_IDS.PAGE_DAILY}]]`, parentId: SEED_IDS.PAGE_MEETINGS },
    { content: 'Renew the passport', todo: 'TODO', due: -3 },
  ])
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await expect(panel(page).getByText('Renew the passport')).toBeVisible()
}

for (const width of [1100, 1440, 1680]) {
  for (const size of ['medium', 'large']) {
    test(`the day keeps two left edges and one right at ${width} px, ${size} text @journal`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1400 })
      await page.addInitScript((s) => localStorage.setItem('agaric-font-size', s), size)
      await waitForBoot(page)
      await seedDay(page)

      const day = page.locator('[data-testid="block-tree"]').first()
      const note = page.getByTestId('block-static').filter({ hasText: 'Plain note text' })
      const noteTask = page.getByTestId('block-static').filter({ hasText: 'Task in the notes' })
      const column = (await textEnds(note)).left
      const text = (await textEnds(noteTask)).left
      // One cell of the outline's grid.
      expect(text - column).toBeCloseTo(size === 'large' ? 27 : 24, 0)

      const tasks = page.getByTestId('due-panel-header')
      const linked = page.locator('.linked-references-header')
      const outgoing = page.locator('.outgoing-links-header')
      const done = page.locator('.done-panel-header')
      const linkedGroup = page.locator('.linked-references-group-header')
      const outgoingGroup = page.locator('.outgoing-links-group-header')
      await outgoing.click()
      const row = panel(page).getByTestId('due-panel-item')

      // Beside the notes: a 48 px gap, the hairline and 24 px, then 335 px of tasks.
      const right = (await ends(day)).right
      const beside = width > 1100
      const taskColumn = beside ? right + 73 : column
      const taskText = taskColumn + text - column
      const taskRight = beside ? taskColumn + 335 : right

      expectOn(column, {
        'Linked chevron': (await ends(chevron(linked))).left,
        'Outgoing chevron': (await ends(chevron(outgoing))).left,
        'linked page chevron': (await ends(chevron(linkedGroup))).left,
        'outgoing page chevron': (await ends(chevron(outgoingGroup))).left,
      })
      expectOn(text, {
        'Linked name': (await textEnds(linked)).left,
        'Outgoing name': (await textEnds(outgoing)).left,
        'linked page': (await textEnds(linkedGroup)).left,
        'linked text': (await textEnds(page.locator('.linked-reference-item-text'))).left,
        'outgoing page': (await textEnds(outgoingGroup)).left,
        'outgoing text': (await textEnds(page.locator('.outgoing-links li'))).left,
      })
      expectOn(taskColumn, {
        'Tasks chevron': (await ends(chevron(tasks))).left,
        'Completed chevron': (await ends(chevron(done))).left,
        'first tab': (await textEnds(panel(page).getByRole('tab'))).left,
        'tabs hairline': (await ends(panel(page).getByRole('tablist'))).left,
        'Overdue heading': (await textEnds(panel(page).getByRole('heading', { level: 2 }))).left,
        'Completed page heading': (await textEnds(page.locator('.done-panel-group-header'))).left,
        checkbox: (await ends(row.locator('.task-checkbox'))).left,
        'Completed check': (
          await ends(page.locator('.done-panel [data-testid="task-checkbox-done"]'))
        ).left,
      })
      expectOn(taskText, {
        'Tasks name': (await textEnds(tasks)).left,
        'Completed name': (await textEnds(done)).left,
        'task text': (await textEnds(row.locator('.due-panel-item-text'))).left,
        'completed text': (await textEnds(page.locator('.done-panel-item-text'))).left,
      })
      expectOn(taskRight, {
        Group: (await ends(page.getByTestId('due-panel-group'))).right,
        'tabs hairline': (await ends(panel(page).getByRole('tablist'))).right,
      })
      // Beside the notes the list scrolls by itself, and its bar has 10 px of its own.
      expectOn(taskRight - (beside ? 10 : 0), {
        'page name': (await textEnds(row.locator('.due-panel-breadcrumb').getByRole('link'))).right,
      })
    })
  }
}

test('the tabs are one row that nothing scrolls, a count 8 px after its label @journal', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 900 })
  await waitForBoot(page)
  await seedDay(page)

  const tabs = panel(page).getByRole('tab')
  await expect(tabs).toHaveCount(6)
  const boxes = await Promise.all((await tabs.all()).map(ends))
  const gaps = boxes.slice(1).map((box, i) => Math.round(box.left - (boxes[i]?.right ?? 0)))
  expect(gaps).toEqual([16, 16, 16, 16, 16])
  const scrolls = await panel(page)
    .getByRole('tablist')
    .evaluate((list) => {
      const viewport = list.closest('[data-slot="scroll-area-viewport"]') as HTMLElement
      return viewport.scrollWidth > viewport.clientWidth
    })
  expect(scrolls).toBe(false)

  const all = tabs.first()
  const count = all.locator('[data-slot="badge"]')
  expect(Math.round((await textEnds(count)).left - (await textEnds(all)).right)).toBe(8)
  await expect(count).toHaveCSS('font-weight', '400')
})

test.describe('the edges on a phone @journal', () => {
  test.use({ viewport: { width: 412, height: 839 }, hasTouch: true, isMobile: true })

  test('the references’ chevrons keep the edge at a finger’s size', async ({ page }) => {
    await waitForBoot(page)
    await seedDay(page)

    const linked = page.locator('.linked-references-header')
    const group = page.locator('.linked-references-group-header')
    const note = page.getByTestId('block-static').filter({ hasText: 'Plain note text' })
    const noteTask = page.getByTestId('block-static').filter({ hasText: 'Task in the notes' })
    expectOn((await textEnds(note)).left, {
      'section chevron': (await ends(chevron(linked))).left,
      'page chevron': (await ends(chevron(group))).left,
    })
    expectOn((await textEnds(noteTask)).left, { page: (await textEnds(group)).left })
  })
})
