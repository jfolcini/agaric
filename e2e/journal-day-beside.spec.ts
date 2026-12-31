/**
 * The journal day's tasks beside its notes (#7590): in a pane of 1200 px and
 * more *Tasks* and *Completed* stand in a column right of the notes and stay in
 * view while the notes scroll; in a narrower one they are under the notes. The
 * pane is the window less the sidebar and the side pane.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  navigateToView,
  scrollerOf,
  seedSearchBlocks,
  setMockLatency,
  test,
  waitForBoot,
} from './helpers'

const tasks = (page: Page) => page.getByTestId('due-panel')
const notes = (page: Page) => page.getByTestId('block-tree').first()
const row = (page: Page, text: string) =>
  tasks(page).getByTestId('due-panel-item').filter({ hasText: text })

async function box(loc: Locator): Promise<{ x: number; y: number; right: number; bottom: number }> {
  const b = await loc.first().boundingBox()
  if (b === null) throw new Error(`not laid out: ${loc.toString()}`)
  return { x: b.x, y: b.y, right: b.x + b.width, bottom: b.y + b.height }
}

async function openDay(page: Page, { width = 1440, noteCount = 1, dueCount = 1, due = 0 } = {}) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width, height: 900 })
  await waitForBoot(page)
  await seedSearchBlocks(page, [
    ...Array.from({ length: noteCount }, (_, i) => ({
      content: i === 0 ? `See [[${SEED_IDS.PAGE_MEETINGS}]]` : `Note ${i}`,
      parentId: SEED_IDS.PAGE_DAILY,
    })),
    ...Array.from({ length: dueCount }, (_, i) => ({
      content: `Errand ${i + 1}`,
      todo: 'TODO' as const,
      due,
    })),
  ])
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await expect(row(page, 'Errand 1').first()).toBeVisible()
}

test('at 1440 px the tasks stand beside the notes and stay in view as they scroll @journal', async ({
  page,
}) => {
  await openDay(page, { noteCount: 60 })

  const day = await box(notes(page))
  const panel = await box(tasks(page))
  // 48 px, the hairline, 24 px.
  expect(Math.round(panel.x - day.right)).toBe(73)
  expect(Math.abs(panel.y - day.y)).toBeLessThanOrEqual(12)

  await page.locator('#main-content').evaluate((el) => el.scrollTo(0, el.scrollHeight))
  await expect(page.getByText('Morning standup notes go here')).not.toBeInViewport()
  await expect(tasks(page).getByRole('tab').first()).toBeInViewport()
  // The references stay under the notes.
  expect((await box(page.locator('.outgoing-links-header'))).right).toBeLessThanOrEqual(
    day.right + 1,
  )
})

test('where the notes have their full width the pair is centred in the pane @journal', async ({
  page,
}) => {
  await openDay(page, { width: 1680 })
  expect((await box(tasks(page))).x).toBeGreaterThan((await box(notes(page))).right)
  const pane = await box(page.locator('[data-slot="main-content"]'))
  const left = (await box(page.locator('h1'))).x - pane.x
  expect(Math.abs(left - (pane.right - (await box(tasks(page))).right))).toBeLessThanOrEqual(1)
})

test('with the side pane open the tasks are under the notes, and the title keeps the notes’ x @journal @sidepane', async ({
  page,
}) => {
  await openDay(page)
  const start = async () => ({
    title: (await box(page.locator('h1'))).x,
    notes: await page
      .getByTestId('block-static')
      .first()
      .evaluate(
        (el) => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft),
      ),
  })
  const beside = await start()
  expect(beside.title).toBeCloseTo(beside.notes, 0)

  await notes(page)
    .locator('[data-type="block-link"]')
    .first()
    .click({ modifiers: ['Shift'] })
  await expect(page.getByRole('complementary', { name: /^Side pane: / })).toBeVisible()

  await expect
    .poll(async () => (await box(tasks(page))).y > (await box(notes(page))).bottom)
    .toBe(true)
  const under = await start()
  expect(under.title).toBeCloseTo(under.notes, 0)
  expect(Math.abs((await box(tasks(page))).right - (await box(notes(page))).right)).toBeLessThan(13)
})

test('beside the notes the six tabs are two rows of three that arrow keys walk in order @journal', async ({
  page,
}) => {
  await openDay(page)
  const tabs = tasks(page).getByRole('tab')
  await expect(tabs).toHaveCount(6)
  const at = await Promise.all((await tabs.all()).map(box))
  expect(new Set(at.slice(0, 3).map((b) => b.y)).size).toBe(1)
  expect(new Set(at.slice(3).map((b) => b.y)).size).toBe(1)
  expect(Math.round((at[3]?.y ?? 0) - (at[0]?.y ?? 0))).toBe(34)
  for (const i of [0, 1, 2]) expect(at[i + 3]?.x).toBeCloseTo(at[i]?.x ?? 0, 0)
  const edge = (await box(tasks(page))).right
  for (const b of at) expect(b.right).toBeLessThanOrEqual(edge)

  await tabs.first().focus()
  for (const i of [1, 2, 3, 4, 5, 0]) {
    await page.keyboard.press('ArrowRight')
    await expect(tabs.nth(i)).toBeFocused()
  }

  // The first tab's focus ring, round the layer behind its word, clears the scroller that
  // clips it, and the line under the tab.
  await tabs.first().focus()
  const room = await tabs.first().evaluate((tab) => {
    const layer = getComputedStyle(tab, '::before')
    const px = Number.parseFloat
    const out = px(layer.outlineOffset) + px(layer.outlineWidth)
    const frame = tab.getBoundingClientRect()
    const clip = tab.closest('[data-slot="scroll-area-viewport"]') as HTMLElement
    const view = clip.getBoundingClientRect()
    return {
      ring: layer.outlineStyle,
      top: frame.top + px(layer.top) - out - view.top,
      left: frame.left + px(layer.left) - out - view.left,
      line: px(layer.bottom) - out,
    }
  })
  expect(room.ring).toBe('solid')
  expect(room.top).toBeGreaterThanOrEqual(0)
  expect(room.left).toBeGreaterThanOrEqual(0)
  expect(room.line).toBeGreaterThan(0)
})

test.describe('on a wide touch screen @journal @mobile', () => {
  test.use({ hasTouch: true })

  test('the two rows of tabs are a touch target each', async ({ page }) => {
    await openDay(page)
    const tabs = tasks(page).getByRole('tab')
    const at = await Promise.all((await tabs.all()).map(box))
    expect(at[3]?.y).toBeGreaterThanOrEqual(at[0]?.bottom ?? 0)
  })
})

test('beside the notes a task’s chips and page stand under its text @journal', async ({ page }) => {
  // Tomorrow: under Today a row shows no date.
  await openDay(page, { due: 1 })
  const errand = row(page, 'Errand 1').first()
  const text = await box(errand.locator('.due-panel-item-text'))
  const chip = await box(errand.locator('.agenda-results-due'))
  const from = await box(errand.locator('.due-panel-breadcrumb').getByRole('link'))
  expect(chip.y).toBeGreaterThanOrEqual(text.bottom)
  expect(chip.x).toBeCloseTo(text.x, 0)
  expect(from.y).toBeGreaterThanOrEqual(text.bottom)
  // The row's tint hangs 12 px past its text.
  expect(from.right).toBeCloseTo((await box(errand)).right - 12, 0)
})

test('a long task list scrolls under its tabs, with Completed still in the window @journal', async ({
  page,
}) => {
  await openDay(page, { dueCount: 40 })
  const list = page.locator('.due-panel-scroll')
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  expect((await box(page.locator('.done-panel'))).bottom).toBeLessThanOrEqual(900)
  // The column's own length adds no scroll to a short day.
  expect(
    await page.locator('#main-content').evaluate((el) => el.scrollHeight - el.clientHeight),
  ).toBeLessThanOrEqual(1)

  // Rows are measured as they mount, so the end moves on the first scroll to it.
  await expect(async () => {
    await list.evaluate((el) => el.scrollTo(0, el.scrollHeight))
    await expect(row(page, 'Design new dashboard')).toBeInViewport({ timeout: 500 })
  }).toPass()
  await expect(tasks(page).getByRole('tab').first()).toBeInViewport()
})

test('under the notes the page scrolls both lists, and moves only when it is scrolled @journal', async ({
  page,
}) => {
  const top = () => page.locator('#main-content').evaluate((el) => el.scrollTop)
  await openDay(page, { width: 1000, noteCount: 40, dueCount: 40 })
  await expect(page.locator('.done-panel')).toBeAttached()
  expect(await scrollerOf(page.locator('.due-panel-blocks'))).toBe('main-content')
  expect(await scrollerOf(page.locator('.done-panel-blocks'))).toBe('main-content')
  const done = page.locator('.done-panel-blocks')
  expect((await box(done.locator('li'))).y).toBeCloseTo((await box(done)).y, 0)
  // The lists' cursors stand on their first rows, far below the notes.
  expect(await top()).toBe(0)

  const last = row(page, 'Design new dashboard')
  await expect(async () => {
    // Rows are measured as they mount, so the end moves on the first scroll to it.
    await page.locator('.due-panel-blocks').evaluate((el) => el.scrollIntoView({ block: 'end' }))
    await expect(last).toBeInViewport({ timeout: 500 })
  }).toPass()
  const before = (await box(last)).y
  const third = row(page, 'Errand 37')
  await third.getByTestId('task-marker').click()
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Errand 37' })).toBeVisible()
  await expect(third).toHaveCount(0)
  // One row left above it, or none if it is the list's end that moved.
  expect(Math.abs((await box(last)).y - before)).toBeLessThanOrEqual(100)
})

test('a day with no tasks keeps the column, so its notes do not move @journal', async ({
  page,
}) => {
  await openDay(page)
  const before = (await box(page.locator('h1'))).x

  // Far enough back that nothing seeded is dated or done there.
  await page.getByRole('button', { name: 'Open calendar picker' }).waitFor()
  for (let i = 0; i < 9; i++) await page.getByRole('button', { name: 'Previous day' }).click()
  await expect(page.getByText('No tasks from other pages.')).toBeVisible()
  await expect(tasks(page)).toHaveCount(0)
  expect((await box(page.locator('h1'))).x).toBeCloseTo(before, 0)

  await page.setViewportSize({ width: 1100, height: 900 })
  await expect(page.getByText('No tasks from other pages.')).toBeHidden()
})

test('the page names of the tasks beside the notes end at one edge, dated today or later @journal', async ({
  page,
}) => {
  await openDay(page)
  await seedSearchBlocks(page, [{ content: 'Later errand', todo: 'TODO', due: 9 }])
  // A row under *Today* has a calendar button, hidden until hovered.
  const nameEnd = async (text: string) =>
    (await box(row(page, text).getByText('Projects', { exact: true }))).right
  await expect(row(page, 'Later errand')).toBeVisible()
  expect(
    Math.abs((await nameEnd('Errand 1')) - (await nameEnd('Later errand'))),
  ).toBeLessThanOrEqual(1)
})

for (const { where, width } of [
  { where: 'under the notes', width: 1280 },
  { where: 'beside them', width: 1440 },
]) {
  test(`a day that opens shows no Add block before its notes, nor Completed before its tasks ${where} @journal`, async ({
    page,
  }) => {
    await openDay(page, { width })
    await navigateToView(page, 'Pages')
    await setMockLatency(page, 250)

    const early = await page.evaluate(
      () =>
        new Promise<string[]>((resolve) => {
          const seen = new Set<string>()
          const start = performance.now()
          const shown = (selector: string, text = '') =>
            [...document.querySelectorAll(`#main-content ${selector}`)].some(
              (el) =>
                el.textContent.includes(text) && el.checkVisibility({ visibilityProperty: true }),
            )
          const read = () => {
            const noteThere = shown('[data-testid="block-static"]')
            const taskThere = shown('[data-testid="due-panel-item"]')
            if (!noteThere && shown('button', 'Add block')) seen.add('Add block')
            if (!taskThere && shown('button', 'Completed')) seen.add('Completed')
            if ((noteThere && taskThere) || performance.now() - start > 10_000) resolve([...seen])
            else requestAnimationFrame(read)
          }
          ;[...document.querySelectorAll<HTMLElement>('[data-slot="sidebar"] button')]
            .find((b) => b.textContent.trim() === 'Journal')
            ?.click()
          requestAnimationFrame(read)
        }),
    )
    expect(early).toEqual([])
    await expect(page.getByRole('button', { name: 'Add block' }).first()).toBeVisible()
  })
}

test('a click on the empty room under the notes starts a line at 1440 px too @journal @editor', async ({
  page,
}) => {
  await openDay(page)
  const pane = await box(page.locator('#main-content'))
  const x = (await box(notes(page))).x + 200
  await page.mouse.click(x, pane.bottom - 60)
  const editor = page.getByRole('textbox', { name: 'Block editor' })
  await expect(editor).toBeFocused()
  await expect(editor).toHaveText('')
})

test('a drag over the notes that strays beside them highlights only the notes @journal @editor', async ({
  page,
}) => {
  await openDay(page, { noteCount: 3 })
  const lines = ['Note 1', 'Note 2']
  const [first, second] = await Promise.all(
    lines.map((line) => box(notes(page).getByTestId('block-static').filter({ hasText: line }))),
  )
  if (first === undefined || second === undefined) throw new Error('no notes')
  const highlighted = () => page.evaluate(() => String(getSelection()).split('\n').filter(Boolean))
  const middle = ({ y, bottom }: { y: number; bottom: number }) => (y + bottom) / 2
  // Between two letters of the line, wherever its text starts.
  const start = first.x + 30

  for (const [beside, one, two] of [
    [(await box(tasks(page))).x + 60, /^.+1$/, lines[1]],
    [100, /^N.*$/, undefined],
  ] as const) {
    await page.mouse.move(start, middle(first))
    await page.mouse.down()
    await page.mouse.move(beside, middle(first), { steps: 8 })
    expect(await highlighted()).toEqual([expect.stringMatching(one)])
    await page.mouse.move(beside, middle(second), { steps: 4 })
    await page.mouse.up()
    expect((await highlighted())[1]).toBe(two)
    await page.keyboard.press('Escape')
    await expect.poll(highlighted).toEqual([])
  }
})

for (const [where, at] of [
  ['under', async (page: Page) => [600, (await box(page.locator('#main-content'))).bottom - 60]],
  [
    'on the message of',
    async (page: Page) => {
      const words = await box(page.getByText(/^Nothing written on/))
      return [words.x + 20, words.y + 5]
    },
  ],
] as const)
  test(`a click ${where} an empty day starts it @journal @editor`, async ({ page }) => {
    await openDay(page)
    await page.getByRole('button', { name: 'Next day' }).click()
    await expect(page.getByText(/^Nothing written on/)).toBeVisible()
    const [x = 0, y = 0] = await at(page)
    await page.mouse.click(x, y)
    await page.keyboard.type('typed at once')
    const editor = page.getByRole('textbox', { name: 'Block editor' })
    await expect(editor).toBeFocused()
    await expect(editor).toHaveText('typed at once')
  })
