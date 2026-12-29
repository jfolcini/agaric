// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  settleBackend,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

/**
 * A due date and a task state reach the agenda. `/due` writes
 * `due_date`; today's Due panel reads
 * `agenda_cache`, which the real backend rebuilds in the background, so a date
 * that saved but never reached the agenda shows only on the bridge. A checkbox
 * changed in Edit as Markdown sets the task state the panel's row shows.
 *
 * The task lives on a page of its own: the journal's Due panel leaves out the
 * day's own blocks.
 */

const PAGE = 'Due date task page'
const TASK = 'pay the invoice'

function todayStr(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** The Today tab's count in the Due panel, after showing that tab. */
async function showTodayTab(page: Page): Promise<number> {
  const tab = page.getByTestId('due-panel').getByRole('tab', { name: /^Today/ })
  await tab.click()
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  return Number(/\d+$/.exec((await tab.textContent()) ?? '')?.[0])
}

/** The task checkbox of block `id`'s row in the Due panel. */
function duePanelMarker(page: Page, id: string) {
  return page.locator(
    `[data-testid="due-panel"] [id="block-item-${id}"] [data-testid="task-marker"]`,
  )
}

/** Show the week, expect the task listed under today `times` times, and go back to the day. */
async function expectInWeek(page: Page, times: number): Promise<void> {
  await page.getByRole('tab', { name: 'Weekly view' }).click()
  const listed = page.locator(`section[id="journal-${todayStr()}"]`).getByTestId('day-task')
  // The seed has tasks due today: the list has been read.
  await expect(listed.first()).toBeVisible()
  await expect(listed.filter({ hasText: TASK })).toHaveCount(times)
  await page.getByRole('tab', { name: 'Daily view' }).click()
}

test('/due today on a TODO lists it in the Due panel and under today in the week; a checkbox changed in Edit as Markdown shows on its row @journal @editor @markdown', async ({
  page,
}) => {
  await waitForBoot(page)
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: PAGE,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  const task = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'content',
    content: TASK,
    parentId: pageId,
    index: null,
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    blockId: null,
  })
  await ipc(page, 'set_todo_state', { blockId: task.id, state: 'TODO' })
  await navigateToView(page, 'Journal')
  await expectInWeek(page, 0)
  const todayBefore = await showTodayTab(page)

  await openPage(page, PAGE)
  await focusBlockById(page, task.id)
  await typeSlashCommand(page, 'due')
  await page.locator('#suggestion-due').click()
  const picker = page.locator('[data-testid="date-picker-popup"]')
  await picker.getByRole('textbox').fill('today')
  await page.keyboard.press('Enter')
  await expect(picker).toBeHidden()
  await expect(page.locator(`[data-block-id="${task.id}"] .due-date-chip`)).toBeVisible()
  // Leave the editor: a page reopened with a block still focused mounts its editor
  // a moment after the page, and the focus it takes closes a menu opened meanwhile.
  await page.keyboard.press('Escape')

  await navigateToView(page, 'Journal')
  expect(await showTodayTab(page)).toBe(todayBefore + 1)
  await expect(duePanelMarker(page, task.id)).toHaveAttribute('aria-label', 'To do')
  await expectInWeek(page, 1)

  // The checkbox, written `- [ ]` in the page's Markdown, becomes `- [/]`.
  await openPage(page, PAGE)
  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Edit as Markdown', exact: true }).click()
  const editor = page.getByRole('textbox', { name: 'Markdown source', exact: true })
  await expect(editor).toContainText(`- [ ] ${TASK}`)
  await expect(editor).toBeFocused()
  // The whole line, selected as a triple click does, is replaced: a caret placed by
  // a click is taken in a moment later, and keys sent sooner act before it.
  const line = editor.locator('[data-source-line]', { hasText: TASK })
  const text = (await line.textContent()) ?? ''
  await line.click({ clickCount: 3 })
  await page.keyboard.insertText(text.replace('- [ ] ', '- [/] '))
  await expect(editor).toContainText(`- [/] ${TASK}`)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(editor).toBeHidden()

  await navigateToView(page, 'Journal')
  // Still open, so still today's.
  expect(await showTodayTab(page)).toBe(todayBefore + 1)
  await expect(duePanelMarker(page, task.id)).toHaveAttribute('aria-label', 'In progress')
  await openPage(page, PAGE)
  await expect(
    page.locator(`[data-block-id="${task.id}"] [data-testid="task-marker"]`),
  ).toHaveAttribute('aria-label', 'In progress')
})

/**
 * A date written under a key with no definition is text, on every device, so
 * it is no agenda date; declaring the key a date makes each such value one.
 * Another block has a date under a declared key: its count shows the day's
 * counts are in before the Review count is looked for.
 */
test('a date under a key with no definition reaches the agenda once the key is declared a date @journal @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: 'Undeclared date page',
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  const declareDate = (key: string) =>
    ipc(page, 'create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key,
      valueType: 'date',
      options: null,
      multiple: null,
      description: null,
    })
  await declareDate('deadline')
  for (const key of ['deadline', 'review']) {
    const block = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content: `the draft's ${key}`,
      parentId: pageId,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      blockId: null,
    })
    await ipc(page, 'set_property', { blockId: block.id, key, value: { value_date: todayStr() } })
  }
  await settleBackend(page)

  const today = page.locator(`section[id="journal-${todayStr()}"]`)
  const reviews = today.getByRole('button', { name: /^\d+ Review items?, click to view$/ })
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Weekly view' }).click()
  await expect(today.getByRole('button', { name: '1 Deadline item, click to view' })).toBeVisible()
  await expect(reviews).toHaveCount(0)

  await declareDate('review')
  await settleBackend(page)
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await page.getByRole('tab', { name: 'Weekly view' }).click()
  await expect(reviews).toHaveAccessibleName('1 Review item, click to view')
})
