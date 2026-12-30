// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { blockRow } from './domain'
import {
  activeDialog,
  activeMenu,
  blurEditors,
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  pageTitle,
  reopenTitled,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'
import { caret, modeSwitch, openInPageMode, PAGE_EDITOR, shownBlocks } from './page-mode'

/**
 * What *Move to page…* keeps and what follows it, on the real backend: the block's
 * child, dates and properties, the reference to it on a third page, the linked
 * references of the page it went to, and the Agenda. One Ctrl+Z on the page it left,
 * before leaving it, puts all of it back and takes the link away. The same from Page
 * view, where the key acts on the page once Escape has left the text.
 */

const SOURCE = 'Trip'
const TARGET = 'Porto'
const THIRD = 'Packing list'
const TASK = 'book the train'
const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }

const makePage = (page: Page, content: string) =>
  ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })

async function add(page: Page, parentId: string, content: string): Promise<string> {
  const row = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'content',
    content,
    parentId,
    index: null,
    scope: SCOPE,
  })
  return row.id
}

/** What the backend holds under `parentId`, in stored order. */
async function stored(page: Page, parentId: string): Promise<string[]> {
  const resp = await ipc<{ items: { content: string }[] }>(page, 'list_blocks', {
    request: { parentId, limit: 100 },
    scope: SCOPE,
  })
  return resp.items.map((item) => item.content)
}

/** Today, by the clock the backend reads too. */
function today(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** The page the Agenda lists the task under. */
async function expectAgendaPage(page: Page, name: string): Promise<void> {
  await settleBackend(page)
  await navigateToView(page, 'Agenda')
  await expect(page.getByTestId('agenda-results-item').filter({ hasText: TASK })).toContainText(
    name,
  )
}

/** *Trip* with a task between two lines, *Porto* with one line, and a reference to the task on a third page. */
async function seed(page: Page) {
  const targetId = await makePage(page, TARGET)
  await add(page, targetId, 'already there')
  const sourceId = await makePage(page, SOURCE)
  await add(page, sourceId, 'one')
  const taskId = await add(page, sourceId, TASK)
  const childId = await add(page, taskId, 'window seat')
  await add(page, sourceId, 'three')
  await add(page, await makePage(page, THIRD), `see ((${taskId}))`)
  await ipc(page, 'set_todo_state', { blockId: taskId, state: 'TODO' })
  await ipc(page, 'set_due_date', { blockId: taskId, date: today() })
  const none = { value_num: null, value_date: null, value_ref: null, value_bool: null }
  await ipc(page, 'set_property', {
    blockId: taskId,
    key: 'assignee',
    value: { value_text: 'Ana', ...none },
  })
  return { targetId, sourceId, taskId, childId }
}

/** On the open *Trip*, move `blockId` to *Porto* from its menu, leaving a link. */
async function moveWithLink(page: Page, blockId: string): Promise<void> {
  await blockRow(page, blockId).locator('[data-testid="block-static"]').click({ button: 'right' })
  await chooseMoveWithLink(page)
}

/** From the open block menu, turn its block into a page. */
async function turnIntoPage(page: Page): Promise<void> {
  const menu = activeMenu(page)
  await menu.getByRole('menuitem', { name: /^Turn into/ }).click()
  await menu.getByRole('menuitem', { name: 'Page', exact: true }).click()
}

/** From the open block menu, move to *Porto*, leaving a link. */
async function chooseMoveWithLink(page: Page): Promise<void> {
  const menu = activeMenu(page)
  await menu.getByRole('menuitem', { name: 'Move & arrange' }).click()
  await menu.getByRole('menuitem', { name: 'Move to page…' }).click()
  const dialog = activeDialog(page)
  await dialog.getByRole('checkbox', { name: 'Leave a link here' }).click()
  await dialog.getByRole('combobox').fill(TARGET)
  await dialog.getByRole('option', { name: TARGET, exact: true }).click()
  await expect(page.getByText('Moved to Porto', { exact: true })).toBeVisible()
  // While it closes, the window still takes an Escape meant for the page.
  await expect(dialog).toBeHidden()
}

/** The task as it shows on the open page: its child under it, its state and its property. */
async function expectWhole(page: Page, taskId: string, childId: string): Promise<void> {
  await expect(page.locator(`li[data-block-id="${childId}"]`)).toHaveAttribute('aria-level', '2')
  await expect(blockRow(page, taskId).getByTestId('task-marker')).toBeVisible()
  await expect(blockRow(page, taskId)).toContainText('Ana')
  expect(await ipc(page, 'get_block', { blockId: taskId })).toMatchObject({
    due_date: today(),
    todo_state: 'TODO',
  })
}

const texts = (page: Page) => page.locator('[data-testid="block-static"]')

test.describe('What a block moved to another page keeps @editor @pages @journal', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('it keeps all it holds, and every view follows it', async ({ page }) => {
    const { targetId, sourceId, taskId, childId } = await seed(page)
    await expectAgendaPage(page, SOURCE)
    await reopenTitled(page, SOURCE)
    await moveWithLink(page, taskId)

    expect(await stored(page, sourceId)).toEqual(['one', `[[${targetId}]]`, 'three'])
    await reopenTitled(page, SOURCE)
    await expect(texts(page)).toHaveText(['one', TARGET, 'three'])

    await reopenTitled(page, TARGET)
    await expect(texts(page)).toHaveText(['already there', TASK, 'window seat'])
    await expectWhole(page, taskId, childId)
    await expect(page.getByTestId('linked-references')).toContainText(SOURCE)

    await reopenTitled(page, THIRD)
    await page.getByTestId('block-ref-chip').filter({ hasText: TASK }).click()
    await expect(pageTitle(page)).toHaveText(TARGET)
    await expectAgendaPage(page, TARGET)
  })

  test('one Ctrl+Z brings it back whole and takes the link away, and Ctrl+Y moves it again', async ({
    page,
  }) => {
    const { targetId, sourceId, taskId, childId } = await seed(page)
    await reopenTitled(page, SOURCE)
    await moveWithLink(page, taskId)
    await expect(texts(page)).toHaveText(['one', TARGET, 'three'])

    await blurEditors(page)
    await page.keyboard.press('Control+z')
    await expect(texts(page)).toHaveText(['one', TASK, 'window seat', 'three'])
    expect(await stored(page, sourceId)).toEqual(['one', TASK, 'three'])
    expect(await stored(page, targetId)).toEqual(['already there'])

    await page.keyboard.press('Control+y')
    await expect(texts(page)).toHaveText(['one', TARGET, 'three'])
    expect(await stored(page, targetId)).toEqual(['already there', TASK])
    await page.keyboard.press('Control+z')
    await expect(texts(page)).toHaveText(['one', TASK, 'window seat', 'three'])

    await expectAgendaPage(page, SOURCE)
    await reopenTitled(page, SOURCE)
    await expectWhole(page, taskId, childId)
    await reopenTitled(page, TARGET)
    await expect(texts(page)).toHaveText(['already there'])
    await expect(page.getByTestId('linked-references')).toHaveCount(0)
  })

  test('from Page view it keeps all it holds too, and one Ctrl+Z after Escape brings it back', async ({
    page,
  }) => {
    const { targetId, sourceId, taskId, childId } = await seed(page)
    await reopenTitled(page, SOURCE)
    await modeSwitch(page, 'Page').click()
    const shown = async () => (await shownBlocks(page)).map(({ text }) => text)
    await expect.poll(shown).toEqual(['one', TASK, 'window seat', 'three'])
    await caret(page, 1, 'end')
    await page.keyboard.press('Shift+F10')
    await chooseMoveWithLink(page)

    await expect.poll(shown).toEqual(['one', TARGET, 'three'])
    expect(await stored(page, sourceId)).toEqual(['one', `[[${targetId}]]`, 'three'])
    expect(await stored(page, targetId)).toEqual(['already there', TASK])

    await expect(page.locator(PAGE_EDITOR)).toBeFocused()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Control+z')
    await expect.poll(shown).toEqual(['one', TASK, 'window seat', 'three'])
    expect(await stored(page, targetId)).toEqual(['already there'])

    await page.keyboard.press('Control+y')
    await expect.poll(shown).toEqual(['one', TARGET, 'three'])
    await modeSwitch(page, 'Blocks').click()
    await reopenTitled(page, TARGET)
    await expect(texts(page)).toHaveText(['already there', TASK, 'window seat'])
    await expectWhole(page, taskId, childId)
    await expectAgendaPage(page, TARGET)
  })

  test('Turn into › Page makes a page of a line and what is under it, from Blocks and from Page view', async ({
    page,
  }) => {
    const { sourceId, taskId } = await seed(page)
    await reopenTitled(page, SOURCE)
    await focusBlockById(page, taskId)
    await page.keyboard.press('End')
    await page.keyboard.type(' home')
    await blockRow(page, taskId).click({ button: 'right' })
    await turnIntoPage(page)
    const title = `${TASK} home`
    await expect(page.locator('[data-sonner-toast]').first()).toContainText(`${title} is a page`)
    const pageOf = async (at: number) => (await stored(page, sourceId))[at]?.slice(2, -2) ?? ''
    await expect
      .poll(() => stored(page, sourceId))
      .toEqual(['one', expect.stringMatching(/^\[\[\w{26}]]$/), 'three'])
    expect(await stored(page, await pageOf(1))).toEqual(['window seat'])

    await page.locator('[data-sonner-toast]').first().getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => stored(page, sourceId)).toEqual(['one', title, 'three'])
    expect(await stored(page, taskId)).toEqual(['window seat'])

    await blurEditors(page)
    await modeSwitch(page, 'Page').click()
    const shown = async () => (await shownBlocks(page)).map(({ text }) => text)
    await expect.poll(shown).toEqual(['one', title, 'window seat', 'three'])
    await caret(page, 1, 'end')
    await page.keyboard.type(' by noon')
    await page.keyboard.press('Shift+F10')
    await turnIntoPage(page)
    // The caret is still in the line, so its link shows as typed.
    await expect.poll(shown).toEqual(['one', `[[${title} by noon]]`, 'three'])
    expect(await stored(page, await pageOf(1))).toEqual(['window seat'])
  })

  test('Turn into › Page takes the section of a heading folded in Page view', async ({ page }) => {
    const sourceId = await makePage(page, SOURCE)
    const lines = ['## Morning', 'pack', 'leave', '## Evening', 'eat']
    for (const line of lines) await add(page, sourceId, line)
    await openInPageMode(page, SOURCE, lines.length)
    await caret(page, 0, 'end')
    await page.keyboard.press('Control+.')
    await page.keyboard.press('Shift+F10')
    await turnIntoPage(page)
    const link = expect.stringMatching(/^## \[\[\w{26}]]$/)
    await expect.poll(() => stored(page, sourceId)).toEqual([link, '## Evening', 'eat'])
    const pageId = (await stored(page, sourceId))[0]?.slice(5, -2) ?? ''
    expect(await stored(page, pageId)).toEqual(['pack', 'leave'])

    await page.locator('[data-sonner-toast]').first().getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => stored(page, sourceId)).toEqual(lines)
  })
})
