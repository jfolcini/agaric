// @real-backend
/**
 * One task, one checkbox: the Due panel, the Agenda and a query row
 * draw a task's state with the block's own checkbox, and the Agenda's ticks
 * it as a block's does. What a tick writes and takes back, in every list:
 * `task-rows-undo.spec.ts`.
 */

import type { Locator } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlock,
  ipc,
  navigateToView,
  openPage,
  runAxe,
  saveBlock,
  seedSearchBlocks,
  test,
  waitForBoot,
  storeTheme,
} from './helpers'

const TAG_WORK = SEED_IDS.TAG_WORK
const TASK = 'Call the plumber'

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-14T10:00:00') })
  await waitForBoot(page)
})

test('a TODO task shows the block checkbox in a block, the Due panel, the Agenda and a query row @journal @editor @search', async ({
  page,
}) => {
  await seedSearchBlocks(page, [{ content: TASK, todo: 'TODO', due: 0, tagIds: [TAG_WORK] }])
  const todoBox = '[data-testid="task-marker"] [data-testid="task-checkbox-todo"]'

  // Leave and re-enter the journal so the Due panel fetches the seeded task.
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  const dueRow = page.getByTestId('due-panel-item').filter({ hasText: TASK })
  await expect(dueRow.locator(todoBox)).toHaveCount(1)

  await page.getByRole('tab', { name: 'Agenda view' }).click()
  const agendaRow = page.getByTestId('agenda-results-item').filter({ hasText: TASK })
  await expect(agendaRow.locator(todoBox)).toHaveCount(1)

  await openPage(page, 'Projects')
  const blockRow = page.locator('[data-testid="sortable-block"]').filter({ hasText: TASK })
  await expect(blockRow.locator(todoBox)).toHaveCount(1)

  await openPage(page, 'Getting Started')
  await focusBlock(page)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('{{query type:tag expr:work}}', { delay: 20 })
  await saveBlock(page)
  const queryRow = page.getByTestId('query-result-item').filter({ hasText: TASK })
  await expect(queryRow.locator(todoBox)).toHaveCount(1)
})

test('the Agenda checkbox ticks the task like a block @journal @editor', async ({ page }) => {
  const [id] = await seedSearchBlocks(page, [{ content: TASK, todo: 'TODO', due: 0 }])
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Agenda view' }).click()
  const marker = page
    .getByTestId('agenda-results-item')
    .filter({ hasText: TASK })
    .getByTestId('task-marker')

  await marker.click()

  await expect
    .poll(
      async () =>
        (await ipc<{ todo_state: string | null }>(page, 'get_block', { blockId: id })).todo_state,
    )
    .toBe('DONE')
  // The click ticked in place: the journal is still showing the Agenda.
  await expect(page.getByTestId('agenda-view')).toBeVisible()
})

test('a press just off the checkbox ticks the task and opens no page @journal', async ({
  page,
}) => {
  await seedSearchBlocks(page, [{ content: TASK, todo: 'TODO', due: 0 }])
  await navigateToView(page, 'Agenda')
  const row = page.getByTestId('agenda-results-item').filter({ hasText: TASK })
  const box = row.getByTestId('task-checkbox-todo')
  for (const [x, y] of [
    [-3, 0],
    [3, 0],
    [0, -3],
    [0, 3],
  ] as const) {
    const at = await box.boundingBox()
    if (at === null) throw new Error('the checkbox is not laid out')
    await page.mouse.click(
      x < 0 ? at.x + x : at.x + (x > 0 ? at.width : at.width / 2) + x,
      y < 0 ? at.y + y : at.y + (y > 0 ? at.height : at.height / 2) + y,
    )
    await expect(row.getByTestId('task-checkbox-done')).toHaveCount(1)
    await page.getByRole('button', { name: 'Undo', exact: true }).last().click()
    await expect(box).toHaveCount(1)
  }
  await expect(page.getByTestId('agenda-view')).toBeVisible()
})

test('in a narrow window only a tag row with a date takes two lines @pages', async ({ page }) => {
  await seedSearchBlocks(page, [
    { content: TASK, todo: 'TODO', due: 0, tagIds: [SEED_IDS.TAG_IDEA] },
    { content: 'Ask about the boiler', tagIds: [SEED_IDS.TAG_IDEA] },
  ])
  await navigateToView(page, 'Tags')
  await page.getByTestId('tag-item-idea').click()
  await page.setViewportSize({ width: 412, height: 900 })
  const row = (text: string) =>
    page.getByTestId('tagged-content').getByRole('listitem').filter({ hasText: text })
  // How far the middle of `part` is under the text's, both in one read: a tag's blocks move up when
  // its pages turn out to be none.
  const underText = (item: Locator, part: string) =>
    item.evaluate((li, selector) => {
      const middle = (target: string) => {
        const box = li.querySelector(target)?.getBoundingClientRect()
        if (!box) throw new Error(`no ${target}`)
        return box.y + box.height / 2
      }
      return middle(selector) - middle('.linked-reference-item-text')
    }, part)
  expect(Math.abs(await underText(row('Ask about the boiler'), 'button'))).toBeLessThan(1)
  expect(await underText(row(TASK), '.due-date-chip')).toBeGreaterThan(10)
})

test('beside the side pane a task keeps its text: its dates go under it @pages @search @sidepane', async ({
  page,
}) => {
  const [, link] = (await seedSearchBlocks(page, [
    {
      content: `${TASK} about the boiler`,
      todo: 'TODO',
      priority: '1',
      due: 0,
      scheduled: 0,
      tagIds: [SEED_IDS.TAG_IDEA],
      props: { context: 'boiler' },
    },
    { content: `See [[${SEED_IDS.PAGE_MEETINGS}]]` },
    { content: '{{query type:property key:context value:boiler}}' },
  ])) as [string, string, string]
  await openPage(page, 'Projects')
  await page
    .locator(`[data-testid="sortable-block"][data-block-id="${link}"] [data-type="block-link"]`)
    .click({ modifiers: ['Shift'] })
  await expect(page.getByRole('complementary', { name: /^Side pane: / })).toBeVisible()
  await page.setViewportSize({ width: 1024, height: 900 })
  const datesUnderText = async (row: Locator) => {
    await expect(row.locator('.due-date-chip')).toBeVisible()
    // Both in one read: a tag's blocks move up when its pages turn out to be none.
    const below = await row
      .getByText('about the boiler')
      .first()
      .evaluate((text) => {
        const date = text.closest('li')?.querySelector('.due-date-chip')
        if (!date) throw new Error('no date')
        const box = text.getBoundingClientRect()
        return date.getBoundingClientRect().y - (box.y + box.height / 2)
      })
    expect(below).toBeGreaterThan(0)
  }

  await datesUnderText(page.getByTestId('query-result-item').filter({ hasText: TASK }))
  await navigateToView(page, 'Tags')
  await page.getByTestId('tag-item-idea').click()
  const tagged = page.getByTestId('tagged-content').getByRole('listitem').filter({ hasText: TASK })
  await datesUnderText(tagged)
  await navigateToView(page, 'Search')
  await page.getByPlaceholder('Search blocks...').fill('plumber')
  await datesUnderText(page.getByRole('option').filter({ hasText: 'about the boiler' }))
})

for (const theme of ['light', 'dark', 'spore-light', 'spore-dark'] as const) {
  test(`the Agenda's task checkboxes have no axe violations in the ${theme} theme @journal @editor`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(storeTheme, theme)
    await page.reload()
    await waitForBoot(page)
    await page.getByRole('tab', { name: 'Agenda view' }).click()
    await expect(page.getByTestId('agenda-view').getByTestId('task-marker').first()).toBeVisible()

    const { violations } = await runAxe(page, '[data-testid="agenda-view"]')
    expect(violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(' ')}`))).toEqual(
      [],
    )
  })
}
