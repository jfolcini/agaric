import { devices, type Locator } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  ipc,
  navigateToView,
  seedSearchBlocks,
  test,
  waitForBoot,
  withTouch,
} from './helpers'

/**
 * The Journal's Month grid on a phone: gridlines run between the
 * week rows as well as between the days, a written day's mark sits on its
 * number's line and a day's count beside its dots, and a tap lists that day
 * under the grid. The grid is pure layout over the mock's pages and agenda counts, so the
 * mock lane shows it failing.
 *
 * The day is two months ahead: next month's grid can begin with this week, whose
 * seeded page and tasks (due at most a week from today) would count too.
 */

const pixel = devices['Pixel 7']
const PHONE = {
  viewport: { width: 412, height: 915 },
  userAgent: pixel.userAgent,
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 1,
}

const now = new Date()
const DAY = new Date(now.getFullYear(), now.getMonth() + 2, 12)
const DAY_ISO = `${DAY.getFullYear()}-${String(DAY.getMonth() + 1).padStart(2, '0')}-12`

test.use(PHONE)

/** How far the count `n` sits right of the cell's last dot, and how far off its line. */
function countBesideDot(cell: Locator, n: number): Promise<{ gap: number; offLine: number }> {
  return cell.evaluate((el, text) => {
    const dot = [...el.querySelectorAll('span[aria-hidden="true"]')].at(-1)
    const count = [...el.querySelectorAll('span')].find((s) => s.textContent === text)
    if (!dot || !count) throw new Error('no dot and count in the cell')
    const d = dot.getBoundingClientRect()
    const c = count.getBoundingClientRect()
    return {
      gap: c.left - d.right,
      offLine: Math.abs(c.top + c.height / 2 - (d.top + d.height / 2)),
    }
  }, String(n))
}

/**
 * The colours painted across the line between two days and across the line
 * between two weeks, other than the cells' own fill. Measured and sampled in one
 * pass, a point every quarter pixel: a 1px line can sit between two whole pixels.
 */
function gridlinePaint(grid: Locator): Promise<{ day: string[]; week: string[] }> {
  return grid.evaluate((el) => {
    const paintAt = (x: number, y: number): string => {
      for (let at = document.elementFromPoint(x, y); at; at = at.parentElement) {
        const bg = getComputedStyle(at).backgroundColor
        if (bg !== 'rgba(0, 0, 0, 0)') return bg
      }
      return 'none'
    }
    const across = (x0: number, y0: number, x1: number, y1: number, fill: string): string[] => {
      const seen = new Set<string>()
      const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 4)
      for (let i = 0; i <= steps; i++) {
        seen.add(paintAt(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps))
      }
      seen.delete(fill)
      return [...seen]
    }
    const rows = el.querySelectorAll('[role="row"]')
    const rect = (row: number, col: number): DOMRect => {
      const cell = rows[row]?.children[col]
      if (!cell) throw new Error(`no cell at row ${row}, column ${col}`)
      return cell.getBoundingClientRect()
    }
    const above = rect(2, 3)
    const below = rect(3, 3)
    const right = rect(2, 4)
    const midX = above.x + above.width / 2
    const midY = above.y + above.height / 2
    const fill = paintAt(midX, midY)
    return {
      day: across(above.right - 2, midY, right.left + 2, midY, fill),
      week: across(midX, above.bottom - 2, midX, below.top + 2, fill),
    }
  })
}

/** How far the mark sits right of the day's number and left of the cell's edge, and how far off the number's line. */
function markBesideNumber(
  cell: Locator,
): Promise<{ gap: number; toEdge: number; offLine: number }> {
  return cell.evaluate((el) => {
    const number = el.querySelector('span')
    const mark = el.querySelector('[data-testid="day-has-page"]')
    if (!number || !mark) throw new Error('no number and mark in the cell')
    const n = number.getBoundingClientRect()
    const m = mark.getBoundingClientRect()
    return {
      gap: m.left - n.right,
      toEdge: el.getBoundingClientRect().right - m.right,
      offLine: Math.abs(m.top + m.height / 2 - (n.top + n.height / 2)),
    }
  })
}

test('Month on a phone draws gridlines between weeks, marks a written day, puts each count beside its dots, a tap lists the day and a second one opens it @mobile @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  const journalId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: DAY_ISO,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  await seedSearchBlocks(page, [
    { content: 'Walked to the lake', parentId: journalId },
    { content: `Due on ${DAY_ISO}`, todo: 'TODO', due: DAY_ISO },
    { content: `Scheduled on ${DAY_ISO}`, todo: 'TODO', scheduled: DAY_ISO },
  ])
  await navigateToView(page, 'Journal')
  await page.getByRole('button', { name: /^Journal view mode/ }).click()
  await page.getByRole('button', { name: 'Month', exact: true }).click()
  const next = page.getByRole('button', { name: 'Next month' })
  await next.click()
  await next.click()

  const grid = page.getByRole('grid', { name: 'Monthly calendar' })
  const cell = grid.locator(`[role="gridcell"][data-date="${DAY_ISO}"]`)
  await expect(cell).toHaveAccessibleName(/, has notes, 2 agenda items$/)
  await expect(grid.getByTestId('day-has-page')).toHaveCount(1)

  // The narrowest phone too.
  for (const width of [360, PHONE.viewport.width]) {
    await page.setViewportSize({ ...PHONE.viewport, width })
    // The day and its count: no words of the note, no task.
    await expect(cell).toHaveText('122')
    const { gap, toEdge, offLine } = await markBesideNumber(cell)
    expect.soft(gap, `gap at ${width}`).toBeGreaterThanOrEqual(2)
    expect.soft(toEdge, `edge at ${width}`).toBeGreaterThanOrEqual(2)
    expect.soft(toEdge, `edge at ${width}`).toBeLessThanOrEqual(8)
    expect.soft(offLine, `line at ${width}`).toBeLessThanOrEqual(1)
  }

  // The count follows the last dot on the same line.
  const { gap, offLine } = await countBesideDot(cell, 2)
  expect.soft(gap).toBeGreaterThanOrEqual(0)
  expect.soft(gap).toBeLessThanOrEqual(6)
  expect.soft(offLine).toBeLessThanOrEqual(3)

  // The line between two week rows is painted like the line between two days.
  await expect(async () => {
    const { day, week } = await gridlinePaint(grid)
    expect(day).toHaveLength(1)
    expect(week).toEqual(day)
  }).toPass({ timeout: 5000 })

  // A contrast theme repaints every fill, and the mark is nothing but one.
  await page.emulateMedia({ forcedColors: 'active' })
  await expect(cell.getByTestId('day-has-page')).toHaveCSS(
    'background-color',
    await cell.evaluate((el) => getComputedStyle(el).color),
  )
  await page.emulateMedia({ forcedColors: 'none' })

  // A finger that slides sideways turns the month, and back.
  const box = await grid.boundingBox()
  if (!box) throw new Error('the grid has no box')
  const { x, y, width, height } = box
  const slide = (from: number, to: number) =>
    withTouch(page, async (touch) => {
      await touch.start(x + width * from, y + height / 2)
      for (let i = 1; i <= 5; i++) {
        await touch.move(x + width * (from + ((to - from) * i) / 5), y + height / 2)
      }
      await touch.end()
    })
  await slide(0.8, 0.2)
  await expect(cell).toHaveCount(0)
  await slide(0.2, 0.8)
  await expect(cell).toBeVisible()

  // A tap lists the day under the grid, a second one opens it.
  await cell.tap()
  const below = page.getByRole('region', { name: /, \d{4}$/ })
  await expect(below.getByText('Walked to the lake')).toBeVisible()
  await expect(below.getByTestId('day-task')).toHaveCount(2)
  await cell.tap()
  await expect(page.getByRole('button', { name: /^Journal view mode: Day/ })).toBeVisible()
  await expect(page.getByTestId('date-display')).toHaveText(
    DAY.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    { useInnerText: true },
  )
  await expect(page.getByText(`Due on ${DAY_ISO}`)).toBeVisible()
})
