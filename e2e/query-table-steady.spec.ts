/**
 * Opening a query table's cell moves nothing around it: its column keeps its
 * width, its row its height, and the field fills the cell, shows its whole value
 * and draws its focus ring inside. What does not fit a cell (a list's items, a date)
 * opens over the table.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, ipc, test, waitForBoot } from './helpers'
import { openPageByTitle, seedPage } from './page-mode'

const EMPTY = {
  value_text: null,
  value_num: null,
  value_date: null,
  value_ref: null,
  value_bool: null,
}

/** One key per type, with its definition and the value the first row holds. */
const KEYS: ReadonlyArray<{
  key: string
  type: string
  value: Record<string, unknown>
  options?: string[]
  multiple?: boolean
}> = [
  { key: 'author', type: 'text', value: { value_text: 'Frank Herbert' } },
  { key: 'pages', type: 'number', value: { value_num: 412 } },
  // The narrowest column there is: its heading and its value are two characters.
  { key: 'nr', type: 'number', value: { value_num: 12 } },
  { key: 'bought', type: 'date', value: { value_date: '2099-01-15' } },
  { key: 'shelf', type: 'select', value: { value_text: 'left' }, options: ['left', 'right'] },
  { key: 'series', type: 'ref', value: { value_ref: SEED_IDS.PAGE_GETTING_STARTED } },
  { key: 'owned', type: 'boolean', value: { value_bool: true } },
  { key: 'lent', type: 'datetime', value: { value_date: '2099-01-15T09:30Z' } },
  {
    // Long enough to wrap, so the row is taller than a field's own height.
    key: 'themes',
    type: 'text',
    value: {
      value_list: ['A desert and its spice', 'Water as wealth', 'Power', 'Faith and prophecy'],
    },
    multiple: true,
  },
]

async function openTable(page: Page): Promise<Locator> {
  await waitForBoot(page)
  const { ids } = await seedPage(page, 'Steady rows', [
    [0, 'Dune'],
    [0, 'A Wizard of Earthsea'],
  ])
  for (const { key, type, value, options, multiple } of KEYS) {
    await ipc(page, 'create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key,
      valueType: type,
      options: options ? JSON.stringify(options) : null,
      multiple: multiple ?? false,
    })
    await ipc(page, 'set_property', { blockId: ids[0], key, value: { ...EMPTY, ...value } })
  }
  await ipc(page, 'set_property', {
    blockId: ids[1],
    key: 'author',
    value: { ...EMPTY, value_text: 'Ursula K. Le Guin' },
  })
  await ipc(page, 'set_todo_state', { blockId: ids[0], state: 'DOING' })
  await ipc(page, 'set_due_date', { blockId: ids[0], date: '2099-02-01' })
  await seedPage(page, 'Steady table', [[0, '{{query type:property key:author table:true}}']])
  await openPageByTitle(page, 'Steady table')
  return page.locator('[data-testid="query-result"] table')
}

/**
 * Every column's edges and every row's, from the table's own corner. The title
 * column stays put while the table scrolls to a cell, so its edge is its width.
 */
function edges(table: Locator): Promise<{ columns: number[]; rows: number[] }> {
  return table.evaluate((el) => {
    const at = el.getBoundingClientRect()
    return {
      columns: [...el.querySelectorAll('th')].map((th, n) => {
        const box = th.getBoundingClientRect()
        return n === 0 ? box.width : box.right - at.left
      }),
      rows: [...el.querySelectorAll('tr')].map((tr) => tr.getBoundingClientRect().bottom - at.top),
    }
  })
}

for (const [where, viewport] of [
  ['a desktop', { width: 1440, height: 900 }],
  ['a narrow window', { width: 390, height: 844 }],
] as const) {
  test(`opening a cell of any type moves no column and no row, in ${where} @editor @pages`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport)
    const table = await openTable(page)
    const row = table.getByRole('row').filter({ hasText: 'Dune' })
    await expect(row.getByRole('button', { name: /^Edit Themes/i })).toBeVisible()
    const still = await edges(table)
    const columns = (await table.getByRole('columnheader').allTextContents()).map((name) =>
      name.toLowerCase(),
    )
    for (const column of ['state', 'due date', ...KEYS.map(({ key }) => key)]) {
      const cell = row.getByRole('cell').nth(columns.indexOf(column))
      // A yes/no cell opens nothing: it is ticked in place.
      const ticked = column === 'owned'
      const closed = ticked
        ? cell.getByRole('checkbox', { name: 'Owned', exact: true })
        : cell.getByRole('button', { name: new RegExp(`^Edit ${column}`, 'i') })
      await closed.press(ticked ? 'Space' : 'Enter')
      if (ticked) await expect(closed).not.toBeChecked()
      else {
        await expect(closed.and(page.locator(':focus'))).toHaveCount(0)
        // A list of pages opens once it is read, and hears no Escape before.
        const opens = page.locator('[role$="dialog"], [role="listbox"], [role="menu"]')
        await expect(cell.locator('input').or(opens).first()).toBeVisible()
      }
      const opened = await edges(table)
      for (const side of ['columns', 'rows'] as const) {
        for (const [n, edge] of opened[side].entries()) {
          expect(
            Math.abs(edge - (still[side][n] as number)),
            `${column} opened: ${side} edge ${n}`,
          ).toBeLessThanOrEqual(1)
        }
      }
      if (ticked) continue
      const field = cell.locator('input')
      if ((await field.count()) > 0) {
        const cut = await field.evaluate((el) => el.scrollWidth - el.clientWidth)
        expect(cut, `${column} opened: what of its value is cut off`).toBe(0)
      }
      await page.keyboard.press('Escape')
      await expect(closed).toBeFocused()
    }
  })
}

test('the field fills its cell, with its focus ring inside @editor @pages', async ({ page }) => {
  const table = await openTable(page)
  const row = table.getByRole('row').filter({ hasText: 'Dune' })
  await row.getByRole('button', { name: /^Edit Author/i }).press('Enter')
  const field = row.getByRole('textbox', { name: /^Author value$/i })
  await expect(field).toBeFocused()
  const { inset, ring } = await field.evaluate((el) => {
    const cell = (el.closest('td') as HTMLElement).getBoundingClientRect()
    const box = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    return {
      inset: [
        box.left - cell.left,
        cell.right - box.right,
        box.top - cell.top,
        cell.bottom - box.bottom,
      ],
      ring: Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth),
    }
  })
  for (const gap of inset) expect(Math.abs(gap)).toBeLessThanOrEqual(1)
  expect(ring).toBeLessThanOrEqual(0)
})

test('an option picked with Enter is written, and its cell stays closed @editor @pages', async ({
  page,
}) => {
  const table = await openTable(page)
  await table.getByRole('button', { name: 'Edit Shelf: left' }).press('Enter')
  await expect(page.getByRole('option', { name: 'left' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('option', { name: 'right' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(table.getByRole('button', { name: 'Edit Shelf: right' })).toBeFocused()
  await expect(page.getByRole('listbox')).toHaveCount(0)
})
