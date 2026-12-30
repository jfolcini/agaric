/**
 * A block's metadata chips stay on their own row under its text
 * at every width, the leading controls (task checkbox, drag handle) sit on the
 * FIRST line of a wrapped block, and the page editor and the journal's block
 * views are capped at the reading width, centred in the content pane, with
 * their header actions ending at the column's edge. On desktop a
 * depth-0 task's checkbox starts where the heading above the tree does, its
 * control lane hanging left of it, clear of the sidebar's resize rail.
 * This is geometry, which happy-dom cannot measure, so it asserts real layout
 * boxes.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlockById,
  ipc,
  openPage,
  openPageMobile,
  replaceEditorText,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'
import { seedPage } from './page-mode'

const PAGE = 'Projects'
const TASK = 'Fix login bug'
const LONG_TEXT = `${TASK} ${'and the session cookie, the redirect loop, the token '.repeat(10)}`
const iPhone13 = devices['iPhone 13']
/** `--container-reading` in `src/index.css` at Medium, in CSS px. */
const READING_WIDTH = 41 * 16

interface Box {
  x: number
  y: number
  width: number
  height: number
}

async function box(locator: Locator): Promise<Box> {
  const b = await locator.boundingBox()
  expect(b, 'element must have a layout box').not.toBeNull()
  return b as Box
}

/** Vertical centre of each rendered text line, top to bottom. */
function lineCentres(text: Locator): Promise<number[]> {
  return text.evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    const centres = [...range.getClientRects()]
      .filter((r) => r.width > 0)
      .map((r) => Math.round((r.top + r.height / 2) * 2) / 2)
    return [...new Set(centres)].toSorted((a, b) => a - b)
  })
}

/**
 * The 1px allowance is font rounding, not slack: a line's half-leading can
 * split unevenly, moving the glyph box's centre half a pixel off the line box
 * the controls centre on.
 */
function expectOnLine(b: Box, lineCentre: number, what: string) {
  const offset = Math.abs(b.y + b.height / 2 - lineCentre)
  expect(offset, `${what} centre vs the first text line`).toBeLessThanOrEqual(1)
}

/** Left edge of the first rendered line of an element's text. */
function textLeft(el: Locator): Promise<number> {
  return el.evaluate((node) => {
    const range = document.createRange()
    range.selectNodeContents(node)
    return range.getClientRects()[0]?.left ?? Number.NaN
  })
}

/**
 * The first depth-0 task's checkbox starts where the heading's text does, and
 * the lane hanging left of it stays clear of the sidebar's resize rail, which
 * reaches into the pane: a grip against the rail turns a near miss into a
 * sidebar resize.
 */
async function expectLaneUnderHeading(page: Page, heading: Locator) {
  const todo = page.getByTestId('task-checkbox-todo')
  const row = page.locator('li[aria-level="1"]').filter({ has: todo }).first()
  await expect(row.getByTestId('task-checkbox-todo')).toBeVisible()
  await expect(heading).toBeVisible()
  const checkbox = await box(row.getByTestId('task-checkbox-todo'))
  const offset = checkbox.x - (await textLeft(heading))
  expect(Math.abs(offset), 'checkbox vs heading text, px').toBeLessThanOrEqual(1)
  const lane = await box(row.locator('.block-control-lane'))
  expect(lane.x + lane.width, 'lane ends left of the checkbox').toBeLessThanOrEqual(checkbox.x)
  const rail = await box(page.locator('[data-slot="sidebar-rail"]'))
  expect(lane.x, 'lane vs the sidebar rail').toBeGreaterThanOrEqual(rail.x + rail.width)
}

const taskRow = (page: Page) => page.locator('[data-testid="sortable-block"]', { hasText: TASK })

test.describe('Block metadata row layout, desktop (#5332) @editor @mobile', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, PAGE)
  })

  test('chips sit on their own row under the text, aligned with it', async ({ page }) => {
    const row = taskRow(page)
    const chips = row.getByTestId('block-metadata-row')
    await expect(chips).toBeVisible()
    const textBox = await box(row.getByTestId('block-static'))
    const chipsBox = await box(chips)

    expect(chipsBox.y).toBeGreaterThanOrEqual(textBox.y + textBox.height)
    expect(chipsBox.x).toBe(textBox.x)
  })

  test('on a wrapped block, the leading controls stay on the FIRST line', async ({ page }) => {
    // In Literata they stand on its letters, below the line's middle (`gutter-alignment`).
    await page.evaluate(() => document.documentElement.setAttribute('data-note-font', 'inter'))
    const row = taskRow(page)
    await focusBlockById(page, (await row.getAttribute('data-block-id')) ?? '')
    await replaceEditorText(page, LONG_TEXT)
    await saveBlock(page, 'Escape')
    // That Escape leaves the block selected; a second Escape clears the selection.
    await page.keyboard.press('Escape')
    await expect(row.getByTestId('task-marker')).toBeVisible()

    const lines = await lineCentres(row.getByTestId('block-static'))
    expect(lines.length, 'the block must wrap to 3+ lines').toBeGreaterThanOrEqual(3)
    const firstLine = lines[0] as number

    expectOnLine(await box(row.getByTestId('task-marker')), firstLine, 'checkbox')
    expectOnLine(await box(row.getByTestId('drag-handle')), firstLine, 'drag handle')
  })
})

test.describe('Block metadata row layout, phone (#5332) @editor @mobile', () => {
  test.use({
    viewport: iPhone13.viewport,
    hasTouch: iPhone13.hasTouch,
    isMobile: iPhone13.isMobile,
    deviceScaleFactor: iPhone13.deviceScaleFactor,
    userAgent: iPhone13.userAgent,
  })

  test('chips stay on their own row under the text', async ({ page }) => {
    await waitForBoot(page)
    await openPageMobile(page, PAGE)

    const row = taskRow(page)
    const chips = row.getByTestId('block-metadata-row')
    await expect(chips).toBeVisible()
    const textBox = await box(row.getByTestId('block-static'))
    const chipsBox = await box(chips)

    expect(chipsBox.y).toBeGreaterThanOrEqual(textBox.y + textBox.height)
    expect(chipsBox.x).toBe(textBox.x)
  })

  test('the room under a line does not depend on whether it wrapped, nor on a chip in it', async ({
    page,
  }) => {
    await waitForBoot(page)
    const words = 'words enough to wrap onto a second row on a phone of this width'
    await seedPage(page, 'Rhythm', [
      [0, `One: ${words}`],
      [0, `Two: #[${SEED_IDS.TAG_WORK}] and ${words}`],
      [0, 'Three.'],
      [0, 'Four.'],
    ])
    await openPageMobile(page, 'Rhythm')
    const rows = page.getByTestId('block-static')
    await expect(rows).toHaveCount(4)
    const centres = await Promise.all((await rows.all()).map(lineCentres))
    const steps = centres.flatMap((lines, i) => {
      const next = centres[i + 1]?.[0]
      return next === undefined ? [] : [next - (lines.at(-1) as number)]
    })
    // A 24 px line between 10 px of room on both sides.
    for (const step of steps) expect(Math.abs(step - 44)).toBeLessThanOrEqual(1)
    const heights = await rows.evaluateAll((els) => els.map((el) => el.clientHeight))
    expect(heights).toEqual([68, 68, 44, 44])

    // Its text stays put as the editor takes its place.
    const before = (await box(rows.nth(2))).height
    await rows.nth(2).tap()
    const editor = page.locator('[data-testid="block-editor"] .ProseMirror')
    await expect(editor).toBeVisible()
    expect((await box(editor)).height).toBe(before)
  })

  test('the checkbox of an embedded task stands on its first line, its chips under the last', async ({
    page,
  }) => {
    await waitForBoot(page)
    const { ids } = await seedPage(page, 'Embedded', [
      [0, 'An embedded task with words enough to wrap onto a second row on a phone'],
      [0, '# A heading'],
    ])
    for (const blockId of ids) await ipc(page, 'set_todo_state', { blockId, state: 'TODO' })
    await ipc(page, 'set_priority', { blockId: ids[0], level: '1' })
    const embeds = ids.map((id) => [0, `{{embed ((${id}))}}`] as const)
    await seedPage(page, 'Host', embeds)
    await openPageMobile(page, 'Host')
    const embedded = (id: string | undefined) => page.locator(`[data-embed-block-id="${id}"]`)
    for (const id of ids) {
      const [first] = await lineCentres(embedded(id).locator('.embed-row-text'))
      const checkbox = await box(embedded(id).getByTestId('task-marker'))
      expect(Math.abs(checkbox.y + checkbox.height / 2 - (first as number))).toBeLessThan(1)
    }
    const row = embedded(ids[0])
    const lines = await lineCentres(row.locator('.embed-row-text'))
    expect(lines).toHaveLength(2)
    const chips = await box(row.getByTestId('block-metadata-row'))
    expect(chips.y - (lines[1] as number)).toBeLessThanOrEqual(16)
  })
})

/**
 * The column's gaps to the content pane, the main scroll viewport with its
 * scrollbar, which stands in the margin. One layout pass reads both, so a sidebar
 * still animating cannot skew them.
 */
function gapsInPane(column: Locator): Promise<{ left: number; right: number }> {
  return column.evaluate((el) => {
    const pane = document.querySelector(
      '[data-slot="main-content"] > [data-slot="scroll-area-viewport"]',
    )
    if (pane === null) throw new Error('main-content viewport not found')
    const { left, right } = pane.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    return { left: r.left - left, right: right - r.right }
  })
}

async function expectCentredInPane(column: Locator, what: string) {
  const gaps = await gapsInPane(column)
  expect(
    Math.abs(gaps.left - gaps.right),
    `${what}: left gap ${gaps.left} vs right gap ${gaps.right}, px`,
  ).toBeLessThanOrEqual(1)
}

async function expectEndsAtRightEdge(action: Locator, column: Locator, what: string) {
  const a = await box(action)
  const c = await box(column)
  expect(
    Math.abs(a.x + a.width - (c.x + c.width)),
    `${what} vs the column's right edge, px`,
  ).toBeLessThanOrEqual(1)
}

async function setSidebar(page: Page, state: 'open' | 'collapsed') {
  if (state === 'open') return
  const sidebar = page.locator('[data-slot="sidebar"]')
  await sidebar.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
  await expect(sidebar).toHaveAttribute('data-state', 'collapsed')
  // The pane widens with the sidebar's width transition; measure after it.
  const gap = page.locator('[data-slot="sidebar-gap"]')
  await expect.poll(() => gap.evaluate((el) => el.getAnimations().length)).toBe(0)
}

test.describe('Reading width, desktop (#5332, #5354) @editor @mobile @journal @pages', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  for (const sidebar of ['open', 'collapsed'] as const) {
    test(`sidebar ${sidebar}: the page editor is capped and centred, its header actions end at its edge`, async ({
      page,
    }) => {
      await openPage(page, PAGE)
      await setSidebar(page, sidebar)
      const column = page.locator('.page-editor')
      expect((await box(column)).width).toBe(READING_WIDTH)
      await expectCentredInPane(column, 'page editor')

      // Page actions is the last of the header's actions, right of the Star.
      await expectEndsAtRightEdge(
        page.getByRole('button', { name: 'Page actions', exact: true }),
        column,
        'Page actions',
      )
    })

    test(`sidebar ${sidebar}: journal day and stream are capped and centred, the month grid is full width`, async ({
      page,
    }) => {
      await setSidebar(page, sidebar)
      // The journal's own panel: the day's task panel has tabs of its own.
      const panel = page.locator('[role="tabpanel"][id^="journal-panel-"]')
      // The day's title row ends with its ⋮, after Blocks | Page and the bookmark.
      const modeSwitch = page.getByRole('radiogroup', { name: 'Editing mode' })
      const dayActions = page.getByRole('button', { name: 'Page actions', exact: true })

      await page.getByRole('tab', { name: 'Daily view' }).click()
      await expect(modeSwitch).toBeVisible()
      // The notes; the day's tasks stand beside them (`journal-day-beside.spec.ts`).
      const title = page.locator('[data-testid="view-header-outlet"]:visible header')
      const day = await box(title)
      expect(day.width).toBeLessThanOrEqual(READING_WIDTH)
      expect(day.width).toBeGreaterThanOrEqual(620)
      await expectEndsAtRightEdge(dayActions, title, "the day's Page actions")

      await page.getByRole('tab', { name: 'Continuous stream view' }).click()
      const stream = page.getByTestId('journal-stream')
      await expect(stream).toBeVisible()
      expect((await box(stream)).width).toBe(READING_WIDTH)
      await expectCentredInPane(stream, 'stream column')

      await page.getByRole('tab', { name: 'Monthly view' }).click()
      await expect(page.locator('[role="gridcell"]').first()).toBeVisible()
      expect((await box(panel)).width).toBeGreaterThan(READING_WIDTH)
    })
  }
})

test.describe('Control lane hangs left of the column, desktop (#5332, #7040) @editor @mobile @journal @pages', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a depth-0 checkbox starts under the page title, its lane left of it', async ({ page }) => {
    await openPage(page, PAGE)
    await expectLaneUnderHeading(page, page.getByRole('textbox', { name: 'Page title' }))
  })

  test('a depth-0 checkbox starts under the journal day heading, its lane left of it', async ({
    page,
  }) => {
    await page.getByRole('tab', { name: 'Daily view' }).click()
    await expectLaneUnderHeading(page, page.getByRole('heading', { level: 1 }))
  })
})
