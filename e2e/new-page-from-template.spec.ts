// @real-backend
import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeDialog,
  activeSheet,
  blurEditors,
  chooseSelectOption,
  expect,
  ipc,
  navigateToView,
  pageTitle,
  reopenPage,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

/**
 * The New page window's *Start from* row: a page made from a template opens
 * with the template's lines in it. What it wrote is read back through the
 * backend.
 */

const SPACE_ID = SEED_IDS.SPACE_PERSONAL
const SCOPE = { kind: 'active', space_id: SPACE_ID }
/** Far enough ahead to be no other seeded task's day. */
const DUE = '2031-05-06'
const TASK = 'Book the train'

interface Row {
  id: string
  content: string | null
  parent_id: string | null
  position: number | null
  todo_state: string | null
  due_date: string | null
}

type Line = [text: string | null, state: string | null, due: string | null, depth: number]

/** The page's lines in order, each with its task state, due date and depth. */
async function linesOf(page: Page, pageId: string): Promise<Line[]> {
  const { blocks } = await ipc<{ blocks: Row[] }>(page, 'load_page_subtree', {
    rootBlockId: pageId,
    scope: SCOPE,
  })
  const under = (parentId: string, depth: number): Line[] =>
    blocks
      .filter((block) => block.parent_id === parentId)
      .toSorted((a, b) => (a.position ?? 0) - (b.position ?? 0))
      .flatMap((block) => {
        const line: Line = [block.content, block.todo_state, block.due_date, depth]
        return [line].concat(under(block.id, depth + 1))
      })
  return under(pageId, 0)
}

async function pageIdOf(page: Page, title: string): Promise<string> {
  const pages = await ipc<Row[]>(page, 'list_all_pages_in_space', { scope: SCOPE, tagIds: null })
  const found = pages.filter((row) => row.content === title)
  expect(found).toHaveLength(1)
  return found[0]?.id ?? ''
}

async function addBlock(page: Page, parentId: string, content: string): Promise<string> {
  const block = await ipc<Row>(page, 'create_block', {
    blockType: 'content',
    content,
    parentId,
    index: null,
    scope: SCOPE,
    blockId: null,
  })
  return block.id
}

/** A template: a heading naming the page, a task with a due date, and a line under the task. */
async function seedTemplate(page: Page, title: string, taskText = TASK): Promise<string> {
  const id = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SPACE_ID,
  })
  await ipc(page, 'set_property', { blockId: id, key: 'template', value: { value_text: 'true' } })
  await addBlock(page, id, '## Plan for <% page title %>')
  const task = await addBlock(page, id, taskText)
  await ipc(page, 'set_todo_state', { blockId: task, state: 'TODO' })
  await ipc(page, 'set_due_date', { blockId: task, date: DUE })
  await addBlock(page, task, 'Window seat')
  await settleBackend(page)
  return id
}

const templateLines = (title: string): Line[] => [
  [`## Plan for ${title}`, null, null, 0],
  [TASK, 'TODO', DUE, 0],
  ['Window seat', null, null, 1],
]

const titleInput = (page: Page): Locator => page.getByRole('textbox', { name: 'New page title' })

/** Has the open window make a page titled `title` from `Trip`. */
async function createFromTrip(page: Page, title: string): Promise<void> {
  await expect(titleInput(page)).toBeVisible()
  await chooseSelectOption(page, 'Start from', 'Trip')
  await titleInput(page).fill(title)
  await titleInput(page).press('Enter')
}

const rowTexts = (page: Page): Locator =>
  page.getByTestId('sortable-block').getByTestId('block-static')

/** The page just made from `Trip` as *Lisbon*: the caret is in its first line. */
async function expectNewLisbon(page: Page): Promise<void> {
  const editor = page.getByTestId('block-editor').locator('[contenteditable="true"]')
  await expect(editor).toBeFocused()
  await expect(editor).toHaveText('## Plan for Lisbon')
  await expect(rowTexts(page)).toHaveText([TASK, 'Window seat'])
}

test.describe('New page from a template @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('the page opens with the template’s lines and its task is in the Agenda', async ({
    page,
  }) => {
    const template = await seedTemplate(page, 'Trip')
    const before = await linesOf(page, template)

    await page.keyboard.press('Control+n')
    await createFromTrip(page, 'Lisbon')

    await expect(pageTitle(page)).toHaveText('Lisbon')
    await expectNewLisbon(page)
    const lisbon = await pageIdOf(page, 'Lisbon')
    expect(await linesOf(page, lisbon)).toEqual(templateLines('Lisbon'))

    // It is there after leaving, and the template is as it was.
    await reopenPage(page, 'Lisbon')
    await expect(rowTexts(page)).toHaveText(['Plan for Lisbon', TASK, 'Window seat'])
    expect(await linesOf(page, lisbon)).toEqual(templateLines('Lisbon'))
    expect(await linesOf(page, template)).toEqual(before)

    await navigateToView(page, 'Agenda')
    await expect(
      page.getByRole('listitem').filter({ hasText: TASK }).filter({ hasText: 'Lisbon' }),
    ).toHaveCount(1)
  })

  test('one Ctrl+Z takes the lines away and leaves the page', async ({ page }) => {
    await seedTemplate(page, 'Trip')
    await page.keyboard.press('Control+n')
    await createFromTrip(page, 'Lisbon')
    await expectNewLisbon(page)
    const lisbon = await pageIdOf(page, 'Lisbon')

    await blurEditors(page)
    await page.keyboard.press('Control+z')

    // The page stays open, with the empty first line every empty page gets.
    await expect.poll(() => linesOf(page, lisbon)).toEqual([['', null, null, 0]])
    await expect(pageTitle(page)).toHaveText('Lisbon')
    await reopenPage(page, 'Lisbon')
    await expect(page.getByText(TASK)).toHaveCount(0)
  })

  test('the caret is where the template says {{cursor}}', async ({ page }) => {
    await seedTemplate(page, 'Trip', 'Book {{cursor}}')
    await page.keyboard.press('Control+n')
    await createFromTrip(page, 'Lisbon')

    const editor = page.getByTestId('block-editor').locator('[contenteditable="true"]')
    await expect(editor).toBeFocused()
    await expect(editor).toHaveText('Book')
  })

  test('a day made by typing its date has the caret where the journal template says {{cursor}}', async ({
    page,
  }) => {
    const day = await seedTemplate(page, 'Day', 'Slept {{cursor}}')
    const value = { value_text: 'true' }
    await ipc(page, 'set_property', { blockId: day, key: 'journal-template', value })
    await page.keyboard.press('Control+n')
    await titleInput(page).fill(DUE)
    await titleInput(page).press('Enter')

    const editor = page.getByTestId('block-editor').locator('[contenteditable="true"]')
    await expect(editor).toBeFocused()
    await expect(editor).toHaveText(/^Slept/)
  })

  test('the title of a page that exists, typed and confirmed at once, opens that page unchanged', async ({
    page,
  }) => {
    await seedTemplate(page, 'Trip')
    const before = await linesOf(page, SEED_IDS.PAGE_MEETINGS)
    await page.keyboard.press('Control+n')
    await createFromTrip(page, 'Meetings')

    // The window says so, the row goes off, and Enter now opens the page.
    await expect(activeDialog(page).getByRole('status')).toHaveText(
      'A page named “Meetings” already exists.',
    )
    await expect(page.getByRole('combobox', { name: 'Start from' })).toBeDisabled()
    await titleInput(page).press('Enter')
    await expect(pageTitle(page)).toHaveText('Meetings')
    expect(await linesOf(page, SEED_IDS.PAGE_MEETINGS)).toEqual(before)
  })
})

test.describe('New page from a template (phone) @pages @editor @mobile', () => {
  const { viewport, defaultBrowserType: _, ...phone } = devices['Pixel 7']
  // What a soft keyboard leaves of the window, which Android shrinks to it.
  test.use({ ...phone, viewport: { width: viewport.width, height: 420 } })

  test('the row is in the sheet above the keyboard and makes the page', async ({ page }) => {
    const longName = 'Notes for the weekly meeting with everyone who works on the house'
    await waitForBoot(page)
    await seedTemplate(page, 'Trip')
    await seedTemplate(page, longName)
    await navigateToView(page, 'Pages')
    await page
      .locator('.page-browser-header')
      .getByRole('button', { name: 'New page', exact: true })
      .tap()
    await expect(titleInput(page)).toBeFocused()
    const row = page.getByRole('combobox', { name: 'Start from' })
    await expect(row).toBeInViewport({ ratio: 1 })
    await row.tap()
    await expect(page.getByRole('option', { name: longName })).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Escape')

    // What a taken title adds to the sheet scrolls; the button stays in sight.
    await titleInput(page).fill('Meetings')
    const sheet = activeSheet(page)
    await expect(sheet.getByRole('status')).toBeInViewport({ ratio: 1 })
    await expect(sheet.getByRole('button', { name: 'Open it', exact: true })).toBeInViewport({
      ratio: 1,
    })
    await titleInput(page).fill('')

    await createFromTrip(page, 'Lisbon')
    await expectNewLisbon(page)
    expect(await linesOf(page, await pageIdOf(page, 'Lisbon'))).toEqual(templateLines('Lisbon'))
  })
})
