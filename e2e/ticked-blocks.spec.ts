// @real-backend
import type { Locator, Page } from '@playwright/test'

import { DEFAULT_LONG_PRESS_DELAY } from '../src/hooks/useLongPress'
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeMenu,
  centerOf,
  expect,
  ipc,
  openPage,
  orderedIds,
  outlastUndoGroup,
  rowOf,
  selectedCheckboxes,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * What is ticked is what changes: a Shift+click range highlights no text and starts at the caret,
 * and the keys the block menu prints act on every ticked block (#8032).
 */

const PAGE = 'Ticked blocks'

/** A page of its own, `lines` in order, open; two spaces of indent are one level. */
async function openSeeded(page: Page, lines: string[]): Promise<string> {
  await waitForBoot(page)
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: PAGE,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  const parents = [pageId]
  const ids = orderedIds(lines.length)
  await ipc(page, 'create_blocks_batch', {
    specs: lines.map((text, i) => {
      const depth = (text.length - text.trimStart().length) / 2
      const parentId = parents[depth]
      parents[depth + 1] = ids[i] as string
      return {
        blockId: ids[i],
        blockType: 'content',
        content: text.trim(),
        parentId,
        position: null,
      }
    }),
  })
  await settleBackend(page)
  await openPage(page, PAGE)
  return pageId
}

const line = (page: Page, text: string): Locator => rowOf(page, text).locator('.block-static')
const editor = (page: Page): Locator => page.locator('li[data-block-id] .ProseMirror')
/** Every row's text, two spaces per level. */
const outline = (page: Page): Promise<string[]> =>
  page
    .locator('li[data-block-id]')
    .evaluateAll((rows) =>
      rows.map(
        (row) =>
          '  '.repeat(Number(row.getAttribute('aria-level')) - 1) +
          (row.querySelector('.block-static, .ProseMirror')?.textContent?.trim() ?? ''),
      ),
    )

const ticked = (page: Page): Promise<string[]> =>
  page
    .locator('li[data-block-id]')
    .filter({ has: selectedCheckboxes(page) })
    .evaluateAll((rows) =>
      rows.map((row) => row.querySelector('.block-static')?.textContent?.trim() ?? ''),
    )
/** Tick the rows from `first` to `last`. */
async function tick(page: Page, first: string, last: string): Promise<void> {
  await line(page, first).click({ modifiers: ['Control'] })
  if (last !== first) await line(page, last).click({ modifiers: ['Shift'] })
}
/** What the backend holds as `field` of each row, top to bottom. */
async function fields(page: Page, field: 'content' | 'todo_state' | 'priority') {
  const ids = await page
    .locator('li[data-block-id]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-block-id') ?? ''))
  return Promise.all(
    ids.map(async (blockId) => {
      const block = await ipc<Record<string, string | null>>(page, 'get_block', { blockId })
      return block[field] ?? null
    }),
  )
}

const LIST = ['milk', 'bread', 'eggs', 'cheese', 'olives']

test.describe('Ticked blocks @editor', () => {
  test('a Shift+click range highlights no text, and Delete takes just what is ticked', async ({
    page,
  }) => {
    await openSeeded(page, LIST)
    await line(page, 'milk').click({ modifiers: ['Control'] })
    await line(page, 'eggs').click({ modifiers: ['Shift'] })
    await expect(selectedCheckboxes(page)).toHaveCount(3)
    expect(await page.evaluate(() => String(getSelection()))).toBe('')

    await page.keyboard.press('Delete')
    await expect.poll(() => outline(page)).toEqual(['cheese', 'olives'])
  })

  test('Shift+click while writing ticks from the block with the caret, and keeps what was typed', async ({
    page,
  }) => {
    await openSeeded(page, LIST)
    await line(page, 'bread').click()
    await expect(editor(page)).toBeFocused()
    await page.keyboard.press('End')
    await page.keyboard.type(' rolls')
    await line(page, 'cheese').click({ modifiers: ['Shift'] })
    await expect(selectedCheckboxes(page)).toHaveCount(3)
    expect(await page.evaluate(() => String(getSelection()))).toBe('')
    expect(await outline(page)).toEqual(['milk', 'bread rolls', 'eggs', 'cheese', 'olives'])
  })

  test('the arrows move the selection, and Tab and Ctrl+Shift+arrows move the ticked blocks', async ({
    page,
  }) => {
    await openSeeded(page, LIST)
    await tick(page, 'milk', 'milk')
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => ticked(page)).toEqual(['bread'])
    await page.keyboard.press('Shift+ArrowDown')
    await page.keyboard.press('Tab')
    await expect
      .poll(() => outline(page))
      .toEqual(['milk', '  bread', '  eggs', 'cheese', 'olives'])
    await page.keyboard.press('Shift+Tab')
    await expect.poll(() => outline(page)).toEqual(LIST)
    await page.keyboard.press('Control+Shift+ArrowDown')
    await expect.poll(() => outline(page)).toEqual(['milk', 'cheese', 'bread', 'eggs', 'olives'])
    await expect.poll(() => ticked(page)).toEqual(['bread', 'eggs'])
    // The cursor's row still has the focus: the arrows go on from it.
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => ticked(page)).toEqual(['olives'])
  })

  test('the task and priority keys change every ticked block, and one undo takes each back', async ({
    page,
  }) => {
    await openSeeded(page, LIST)
    await tick(page, 'milk', 'eggs')
    await page.keyboard.press('Control+Enter')
    await expect
      .poll(() => fields(page, 'todo_state'))
      .toEqual(['TODO', 'TODO', 'TODO', null, null])
    await outlastUndoGroup(page)
    await page.keyboard.press('Control+Shift+Digit2')
    await expect.poll(() => fields(page, 'priority')).toEqual(['2', '2', '2', null, null])
    await page.keyboard.press('Control+z')
    await expect.poll(() => fields(page, 'priority')).toEqual([null, null, null, null, null])
    expect(await fields(page, 'todo_state')).toEqual(['TODO', 'TODO', 'TODO', null, null])
    await page.keyboard.press('Control+z')
    await expect.poll(() => fields(page, 'todo_state')).toEqual([null, null, null, null, null])
  })

  test('blocks moved apart come back with one undo', async ({ page }) => {
    await openSeeded(page, LIST)
    await line(page, 'bread').click({ modifiers: ['Control'] })
    await line(page, 'cheese').click({ modifiers: ['Control'] })
    await page.keyboard.press('Tab')
    await expect
      .poll(() => outline(page))
      .toEqual(['milk', '  bread', 'eggs', '  cheese', 'olives'])
    await page.keyboard.press('Control+z')
    await expect.poll(() => outline(page)).toEqual(LIST)
  })

  test('Ctrl+. folds the ticked blocks and opens no palette', async ({ page }) => {
    await openSeeded(page, ['fruit', '  apple', 'bread', 'dairy', '  milk'])
    await tick(page, 'fruit', 'dairy')
    await page.keyboard.press('Control+.')
    await expect.poll(() => outline(page)).toEqual(['fruit', 'bread', 'dairy'])
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.keyboard.press('Control+.')
    await expect.poll(() => outline(page)).toEqual(['fruit', '  apple', 'bread', 'dairy', '  milk'])
  })

  test('Turn into, by its key and the menu, changes all of them as one step', async ({ page }) => {
    await openSeeded(page, LIST)
    await tick(page, 'milk', 'eggs')
    await page.keyboard.press('Control+Alt+Digit2')
    await expect
      .poll(() => fields(page, 'content'))
      .toEqual(['## milk', '## bread', '## eggs', 'cheese', 'olives'])
    await page.keyboard.press('Control+z')
    await expect.poll(() => fields(page, 'content')).toEqual(LIST)

    await page.keyboard.press('Control+Shift+l')
    const menu = activeMenu(page)
    await menu.getByRole('menuitem', { name: 'Quote' }).click()
    await expect
      .poll(() => fields(page, 'content'))
      .toEqual(['> milk', '> bread', '> eggs', 'cheese', 'olives'])
    await page.keyboard.press('Control+z')
    await expect.poll(() => fields(page, 'content')).toEqual(LIST)
  })

  test('the Menu key opens the menu of the selected block, whole in a low window', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await openSeeded(page, LIST)
    await line(page, 'eggs').click()
    await expect(editor(page)).toBeFocused()
    await page.keyboard.press('Escape')
    await expect.poll(() => ticked(page)).toEqual(['eggs'])
    await page.keyboard.press('Shift+F10')
    const menu = activeMenu(page)
    await expect(menu.getByRole('menuitem').first()).toBeFocused()
    expect(await menu.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
    await expect(menu.getByRole('menuitem', { name: /^Delete/ })).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Tab')
    await expect(rowOf(page, 'eggs')).toBeFocused()
  })

  test('Escape in the menu closes it alone, and after a row of it the keys go on from the selection', async ({
    page,
  }) => {
    await openSeeded(page, LIST)
    await tick(page, 'milk', 'bread')
    await page.keyboard.press('Shift+F10')
    await expect(activeMenu(page).getByRole('menuitem').first()).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(activeMenu(page)).toHaveCount(0)
    expect(await ticked(page)).toEqual(['milk', 'bread'])
    await expect(rowOf(page, 'bread')).toBeFocused()

    await page.keyboard.press('Shift+F10')
    await activeMenu(page)
      .getByRole('menuitem', { name: /^Cycle task state/ })
      .click()
    await expect.poll(() => fields(page, 'todo_state')).toEqual(['TODO', 'TODO', null, null, null])
    await expect(rowOf(page, 'bread')).toBeFocused()
    await page.keyboard.press('Shift+F10')
    await expect(activeMenu(page)).toBeVisible()
  })

  test('a menu row leaves the page where it is when the cursor is far down', async ({ page }) => {
    const lines = Array.from({ length: 45 }, (_, i) => `line ${i + 10}`)
    await openSeeded(page, lines)
    const last = page.locator('li[data-block-id]').last()
    await tick(page, 'line 10', 'line 10')
    // A row far off screen shows its text once scrolled to.
    await last.scrollIntoViewIfNeeded()
    await line(page, 'line 54').click({ modifiers: ['Shift'] })
    await page.locator('li[data-block-id]').first().scrollIntoViewIfNeeded()
    await expect(last).not.toBeInViewport()
    await line(page, 'line 11').click({ button: 'right' })
    await activeMenu(page)
      .getByRole('menuitem', { name: /^Cycle task state/ })
      .click()
    await expect(activeMenu(page)).toHaveCount(0)
    await expect(last).toBeFocused()
    await expect(line(page, 'line 11')).toBeInViewport()
    await expect(last).not.toBeInViewport()
  })

  test('Expand on several ticked blocks unfolds them all, and folds none', async ({ page }) => {
    const all = ['fruit', '  apple', 'bread', '  roll', 'dairy', '  milk']
    await openSeeded(page, all)
    await tick(page, 'fruit', 'fruit')
    await page.keyboard.press('Control+.')
    await expect.poll(() => outline(page)).toEqual(['fruit', ...all.slice(2)])
    await tick(page, 'bread', 'bread')
    await tick(page, 'dairy', 'dairy')
    expect(await ticked(page)).toEqual(['fruit', 'bread', 'dairy'])
    await rowOf(page, 'fruit').click({ button: 'right' })
    await activeMenu(page)
      .getByRole('menuitem', { name: /^Expand/ })
      .click()
    await expect.poll(() => outline(page)).toEqual(all)
  })

  test('a click on the grip opens the block menu, and a drag from it shows no tooltip', async ({
    page,
  }) => {
    await openSeeded(page, LIST)
    await rowOf(page, 'milk').hover()
    const grip = rowOf(page, 'milk').getByTestId('drag-handle')
    await grip.click()
    await expect(activeMenu(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(activeMenu(page)).toHaveCount(0)

    const at = await centerOf(grip, 'the grip')
    await page.mouse.move(at.x + 300, at.y)
    await page.mouse.move(at.x, at.y, { steps: 5 })
    const tip = page.locator('[data-slot="tooltip-content"]')
    await expect(tip).toContainText('Click for the menu, drag to move')
    await page.mouse.down()
    // Past the hold after which a pressed control shows its tooltip.
    await page.waitForTimeout(DEFAULT_LONG_PRESS_DELAY + 100)
    await page.mouse.move(at.x, at.y + 40, { steps: 6 })
    await expect(page.getByTestId('sortable-block-overlay')).toBeVisible()
    await expect(tip).toHaveCount(0)
    await expect(page.getByTestId('sortable-block-overlay')).toHaveText('milk')
    await page.mouse.up()
    await expect(activeMenu(page)).toHaveCount(0)
  })

  for (const held of ['bread', 'eggs']) {
    test(`three ticked blocks dragged by ${held} land where the pointer is`, async ({ page }) => {
      await openSeeded(page, ['one', 'two', 'three', 'four', 'milk', 'bread', 'eggs', 'nine'])
      await tick(page, 'milk', 'eggs')
      await rowOf(page, held).hover()
      const from = await centerOf(rowOf(page, held).getByTestId('drag-handle'), 'the grip')
      const to = await centerOf(line(page, 'three'), 'the row to drop on')
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(from.x, from.y - 14, { steps: 4 })
      await page.mouse.move(from.x, to.y, { steps: 14 })
      await expect
        .poll(async () => {
          const ghost = await page.getByTestId('sortable-block-overlay').boundingBox()
          return ghost === null ? null : Math.abs(ghost.y + ghost.height / 2 - to.y) < 16
        })
        .toBe(true)
      await page.mouse.up()
      await expect
        .poll(() => outline(page))
        .toEqual(['one', 'two', 'milk', 'bread', 'eggs', 'three', 'four', 'nine'])
    })
  }
})

test.describe('Ticked blocks on two days @editor @journal', () => {
  const TODAY = SEED_IDS.BLOCK_DAILY_1
  const OTHER = 'A note on another day'
  const row = (page: Page, id: string): Locator => page.locator(`li[data-block-id="${id}"]`)
  const stored = async (page: Page, blockId: string) => {
    const { content, todo_state } = await ipc<{ content: string; todo_state: string | null }>(
      page,
      'get_block',
      { blockId },
    )
    return { content, todo_state }
  }

  /** The week, with a block written on a day that is not today: its id. */
  async function openWeek(page: Page): Promise<string> {
    // Mount every day's tree at once instead of on scroll (DaySection).
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForBoot(page)
    await page.getByRole('tab', { name: 'Weekly view' }).click()
    const day = page.locator('section[id^="journal-2"]').filter({ hasText: 'Nothing written on' })
    await day.first().getByRole('button', { name: 'Add block' }).click()
    await expect(editor(page)).toBeVisible()
    await editor(page).pressSequentially(OTHER)
    await page.keyboard.press('Escape')
    const id = (await rowOf(page, OTHER).getAttribute('data-block-id')) as string
    await expect.poll(async () => (await stored(page, id)).content).toBe(OTHER)
    await page.keyboard.press('Escape')
    await expect(selectedCheckboxes(page)).toHaveCount(0)
    await outlastUndoGroup(page)
    return id
  }
  const tickRow = (page: Page, id: string) =>
    row(page, id)
      .locator('.block-static')
      .click({ modifiers: ['Control'] })

  test('undo takes back what a key did to today’s block, not the day written on before', async ({
    page,
  }) => {
    const other = await openWeek(page)
    const before = await stored(page, TODAY)
    await tickRow(page, TODAY)
    await page.keyboard.press('Control+Enter')
    await expect.poll(async () => (await stored(page, TODAY)).todo_state).toBe('TODO')
    await page.keyboard.press('Control+z')
    await expect.poll(() => stored(page, TODAY)).toEqual(before)
    expect((await stored(page, other)).content).toBe(OTHER)
  })

  test('Shift+click and the arrows go on from one day into the next', async ({ page }) => {
    const other = await openWeek(page)
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll('.block-tree > li[data-block-id]')].map((el) =>
        el.getAttribute('data-block-id'),
      ),
    )
    const [from, to] = [rows.indexOf(TODAY), rows.indexOf(other)].toSorted((a, b) => a - b)
    const between = rows.slice(from, (to as number) + 1) as string[]
    const selected = () =>
      page
        .locator('.block-tree > li[data-block-id]')
        .filter({ has: selectedCheckboxes(page) })
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-block-id')))
    await tickRow(page, between[0] as string)
    await row(page, between.at(-1) as string)
      .locator('.block-static')
      .click({ modifiers: ['Shift'] })
    await expect.poll(selected).toEqual(between)

    // Down over the edge of the first day, a block at a time.
    await page.keyboard.press('Escape')
    await tickRow(page, between[0] as string)
    for (let i = 1; i < between.length; i += 1) await page.keyboard.press('Shift+ArrowDown')
    await expect.poll(selected).toEqual(between)
    await page.keyboard.press('ArrowUp')
    await expect.poll(selected).toEqual(between.slice(-2, -1))
  })

  test('a key acts on both days as one step', async ({ page }) => {
    const other = await openWeek(page)
    const both = async () => [await stored(page, TODAY), await stored(page, other)]
    const before = await both()
    await tickRow(page, TODAY)
    await tickRow(page, other)
    await page.keyboard.press('Control+Enter')
    const tasks = before.map((block) => ({ ...block, todo_state: 'TODO' }))
    await expect.poll(both).toEqual(tasks)
    await page.keyboard.press('Control+z')
    await expect.poll(both).toEqual(before)
    await expect(row(page, TODAY).getByRole('checkbox', { name: /^Task/ })).toHaveCount(0)
    await outlastUndoGroup(page)

    await page.keyboard.press('Delete')
    await expect(row(page, TODAY)).toHaveCount(0)
    await expect(row(page, other)).toHaveCount(0)
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'deleted' })
    await expect(toast).toHaveCount(1)
    await expect(toast).toContainText('2')
    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect(row(page, TODAY)).toBeVisible()
    await expect(row(page, other)).toBeVisible()
    expect(await both()).toEqual(before)
  })

  test('the block menu acts on both days as one step, and has no row for one of them', async ({
    page,
  }) => {
    const other = await openWeek(page)
    const both = async () => [await stored(page, TODAY), await stored(page, other)]
    const before = await both()
    await tickRow(page, other)
    await tickRow(page, TODAY)

    await page.keyboard.press('Control+Shift+l')
    const menu = activeMenu(page)
    await expect(menu.getByRole('menuitem', { name: 'Text' })).toBeFocused()
    await menu.getByRole('menuitem', { name: 'Move & arrange' }).click()
    await expect(menu.getByRole('menuitem', { name: /^Move down/ })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /^Move to page/ })).toHaveCount(0)
    await menu.getByRole('menuitem', { name: 'Quote' }).click()
    const quotes = before.map((block) => ({ ...block, content: `> ${block.content}` }))
    await expect.poll(both).toEqual(quotes)
    await page.keyboard.press('Control+z')
    await expect.poll(both).toEqual(before)
    await outlastUndoGroup(page)

    await page.keyboard.press('Shift+F10')
    await menu.getByRole('menuitem', { name: 'Delete 2 selected' }).click()
    await expect(row(page, TODAY)).toHaveCount(0)
    await expect(row(page, other)).toHaveCount(0)
    await page.keyboard.press('Control+z')
    await expect(row(page, TODAY)).toBeVisible()
    await expect(row(page, other)).toBeVisible()
    expect(await both()).toEqual(before)
  })
})
