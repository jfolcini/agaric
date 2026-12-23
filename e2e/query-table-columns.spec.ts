/**
 * A query table shows the columns the user picked, in the order they
 * picked, and the choice is stored in the query block itself.
 *
 * Seed data: BLOCK_MTG_1 carries context=@office, project=alpha and
 * BLOCK_MTG_2 context=@remote, project=beta.
 */

import {
  expect,
  expectNoHorizontalOverflow,
  focusBlock,
  ipc,
  openPage,
  reopenPage,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'
import { modeSwitch, openPageByTitle, PAGE_EDITOR, seedPage } from './page-mode'

test('picked query table columns keep their order after navigating away and back @search @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  await focusBlock(page)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('{{query type:property key:project table:true}}', { delay: 20 })
  await saveBlock(page)

  const queryResult = page
    .locator('[data-testid="sortable-block"]')
    .first()
    .locator('[data-testid="query-result"]')
  const headers = queryResult.getByRole('columnheader')
  await expect(headers).toHaveText([
    'Content',
    'Status',
    'Priority',
    'Due date',
    'Scheduled',
    'context',
    'project',
    'Page',
  ])

  const picker = queryResult.getByRole('button', { name: 'Choose columns' })
  for (const column of ['Status', 'Priority', 'Due date', 'Scheduled']) {
    await picker.click()
    await page.getByRole('checkbox', { name: column, exact: true }).click()
    await page.keyboard.press('Escape')
  }
  await picker.click()
  await page.getByRole('button', { name: 'Move project up' }).click()
  await page.keyboard.press('Escape')
  await expect(headers).toHaveText(['Content', 'project', 'context', 'Page'])

  await reopenPage(page, 'Getting Started')
  await expect(headers).toHaveText(['Content', 'project', 'context', 'Page'])
  // Each row's cells follow the header order: project, then context.
  await expect(queryResult.getByRole('row').filter({ hasText: 'alpha' })).toContainText(
    'alpha@office',
  )
})

test('query table cells hold their words whole beside a long one, in block mode and page mode @search @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  const { ids } = await seedPage(page, 'Whole words task', [
    [0, 'A task with a long sentence for its text. '.repeat(6).trim()],
  ])
  await seedPage(page, 'Whole words table', [
    [0, '{{query type:property key:shelf-side table:true}}'],
  ])
  const text = (value: string) => ({
    value_text: value,
    value_num: null,
    value_date: null,
    value_ref: null,
    value_bool: null,
  })
  await ipc(page, 'set_todo_state', { blockId: ids[0], state: 'DOING' })
  await ipc(page, 'set_due_date', { blockId: ids[0], date: '2099-01-15' })
  await ipc(page, 'set_scheduled_date', { blockId: ids[0], date: '2099-01-14' })
  await ipc(page, 'set_property', { blockId: ids[0], key: 'shelf-side', value: text('left') })
  // A long value still wraps between its words.
  const long = 'What the shelf is for, in a sentence. '.repeat(5).trim()
  await ipc(page, 'set_property', { blockId: ids[0], key: 'about', value: text(long) })

  const table = page.locator('[data-testid="query-result"] table')
  /** How many lines each header and value is drawn over. */
  const lines = () =>
    table.locator('th, td').evaluateAll((cells) =>
      Object.fromEntries(
        cells.map((cell) => {
          const tops = new Set<number>()
          const words = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
          for (let node = words.nextNode(); node !== null; node = words.nextNode()) {
            const range = document.createRange()
            range.selectNodeContents(node)
            for (const line of range.getClientRects()) tops.add(Math.round(line.top))
          }
          return [cell.textContent, tops.size]
        }),
      ),
    )
  const expectWhole = async (where: string) => {
    await expect(table.getByRole('cell', { name: '2099-01-15' })).toBeVisible()
    const { [long]: longLines, ...rest } = await lines()
    expect(longLines, `${where}: a long value wraps`).toBeGreaterThan(1)
    expect(rest, where).toEqual(Object.fromEntries(Object.keys(rest).map((cell) => [cell, 1])))
    expect(Object.keys(rest)).toEqual(
      expect.arrayContaining([
        'Due date',
        'Scheduled',
        'shelf-side',
        'DOING',
        '2099-01-15',
        '2099-01-14',
      ]),
    )
    await expectNoHorizontalOverflow(page, undefined, where)
  }

  await openPageByTitle(page, 'Whole words table')
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport)
    await expectWhole(`block mode, ${viewport.width} px`)
  }
  await page.setViewportSize({ width: 900, height: 800 })
  await modeSwitch(page, 'Page').click()
  // Block mode's table is gone before page mode's is measured.
  await expect(page.locator(PAGE_EDITOR).locator('table')).toBeVisible()
  await expect(table).toHaveCount(1)
  await expectWhole('page mode')
})
