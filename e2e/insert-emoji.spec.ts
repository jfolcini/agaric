// @real-backend
import type { Locator, Page } from '@playwright/test'

import {
  caretSettled,
  activeDialog,
  expect,
  ipc,
  navigateToView,
  openPage,
  pageTitle,
  readClipboard,
  reopenPage,
  saveBlock,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'
import { openInPageMode, openPageByTitle, PAGE_EDITOR, SCOPE, seedPage } from './page-mode'

/**
 * *Insert emoji…* on a right-click (#7611): the emoji lands at the clicked place in a block, a page
 * mode block, a canvas card and the page's title, is still there after leaving the page and coming
 * back, and one undo takes it out.
 */

const TITLE = 'Emoji by menu'
const TEXT = 'Wonderful morning'
const WITH_ROCKET = 'Wond🚀erful morning'

/** Right-click `text` between its characters `at - 1` and `at`. */
async function rightClickIn(text: Locator, at: number): Promise<void> {
  const point = await text.evaluate((el, offset) => {
    const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode() as Text
    const range = document.createRange()
    range.setStart(node, offset)
    range.setEnd(node, offset + 1)
    const box = range.getBoundingClientRect()
    return { x: box.left + 1, y: box.top + box.height / 2 }
  }, at)
  await text.page().mouse.click(point.x, point.y, { button: 'right' })
}

async function pickRocket(page: Page): Promise<void> {
  const picker = activeDialog(page)
  await picker.getByRole('searchbox', { name: 'Search emoji', exact: true }).fill('rocket')
  await picker.getByRole('gridcell', { name: 'rocket', exact: true }).click()
  await expect(picker).toHaveCount(0)
}

const insertRow = (page: Page) => page.getByRole('menuitem', { name: 'Insert emoji…', exact: true })

/** The text the backend holds for each block of page `pageId`. */
async function stored(page: Page, pageId: string): Promise<Array<string | null>> {
  await settleBackend(page)
  const { blocks } = await ipc<{ blocks: Array<{ content: string | null }> }>(
    page,
    'load_page_subtree',
    { rootBlockId: pageId, scope: SCOPE },
  )
  return blocks.map((block) => block.content)
}

const staticBlock = (page: Page, id: string | undefined) =>
  page.locator(`[data-testid="block-static"][data-block-id="${id}"]`)

test('an emoji picked before the editor had opened lands in the block @editor', async ({
  page,
}) => {
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(/\/assets\/RovingEditorHost-.*\.js$/, async (route) => {
    await held
    await route.continue()
  })
  await waitForBoot(page)
  const { pageId, ids } = await seedPage(page, TITLE, [[0, TEXT]])
  await openPage(page, TITLE)

  await rightClickIn(staticBlock(page, ids[0]), 4)
  await insertRow(page).click()
  await expect(activeDialog(page).getByRole('searchbox')).toBeFocused()
  release()
  const editor = page.getByTestId('block-editor').locator('.ProseMirror')
  await expect(editor).toHaveText(TEXT)
  await pickRocket(page)
  await expect(editor).toHaveText(WITH_ROCKET)

  await saveBlock(page, 'Escape')
  expect(await stored(page, pageId)).toEqual([WITH_ROCKET])
})

test('a block that is not being edited takes the emoji where it was right-clicked @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  const { pageId, ids } = await seedPage(page, TITLE, [
    [0, TEXT],
    [0, 'Other'],
  ])
  await openPage(page, TITLE)
  // With another block open, whose text is saved first.
  await staticBlock(page, ids[1]).click()
  await expect(page.getByTestId('block-editor').locator('.ProseMirror')).toBeFocused()
  await page.keyboard.type(' block')

  await rightClickIn(staticBlock(page, ids[0]), 4)
  await insertRow(page).click()
  await pickRocket(page)
  const editor = page.getByTestId('block-editor').locator('.ProseMirror')
  await expect(editor).toHaveText(WITH_ROCKET)
  await expect(editor).toBeFocused()

  await saveBlock(page, 'Escape')
  await reopenPage(page, TITLE)
  await expect(staticBlock(page, ids[0])).toHaveText(WITH_ROCKET)
  expect(await stored(page, pageId)).toEqual([WITH_ROCKET, 'Other block'])

  // Opened on the row and not on its text, as the menu key does, the emoji goes to the block's end,
  // the cursor behind it, and one undo removes it.
  await page
    .locator(`[data-testid="sortable-block"][data-block-id="${ids[1]}"]`)
    .dispatchEvent('contextmenu', { bubbles: true, cancelable: true })
  await insertRow(page).click()
  await pickRocket(page)
  await expect(editor).toHaveText('Other block🚀')
  await page.keyboard.press('Control+z')
  await expect(editor).toHaveText('Other block')
  await page.keyboard.type('!')
  await saveBlock(page, 'Escape')
  expect(await stored(page, pageId)).toEqual([WITH_ROCKET, 'Other block!'])
})

test('page mode takes the emoji where a block was right-clicked @editor', async ({ page }) => {
  await waitForBoot(page)
  const { pageId, ids } = await seedPage(page, TITLE, [
    [0, 'First'],
    [0, TEXT],
  ])
  await openInPageMode(page, TITLE, 2)
  const text = page.locator(`${PAGE_EDITOR} [data-page-block-id="${ids[1]}"] .page-block-content`)

  await rightClickIn(text, 4)
  await insertRow(page).click()
  await pickRocket(page)
  await expect(text).toHaveText(WITH_ROCKET)
  await page.keyboard.press('Control+z')
  await expect(text).toHaveText(TEXT)

  await rightClickIn(text, 4)
  await insertRow(page).click()
  await pickRocket(page)
  await page.keyboard.type('!')
  await openPageByTitle(page, 'Getting Started')
  await openPageByTitle(page, TITLE)
  await expect(text).toHaveText('Wond🚀!erful morning')
  expect(await stored(page, pageId)).toEqual(['First', 'Wond🚀!erful morning'])
})

test('a canvas card takes the emoji where it was right-clicked @canvas', async ({ page }) => {
  await waitForBoot(page)
  const { pageId, ids } = await seedPage(page, TITLE, [
    [0, TEXT],
    [0, 'Other'],
  ])
  for (const [blockId, key, value_text] of [
    [pageId, 'canvas', 'true'],
    [ids[0], 'canvas_rect', '[0,0,240,120]'],
    [ids[1], 'canvas_rect', '[400,0,240,120]'],
  ]) {
    await ipc(page, 'set_property', { blockId, key, value: { value_text } })
  }
  await openPage(page, TITLE)
  const card = (text: string) => page.getByTestId('canvas-card').filter({ hasText: text })
  const cardRow = page.getByRole('button', { name: 'Insert emoji…', exact: true })
  // A card open for typing is saved and left by the right-click on another.
  await card('Other').dblclick()
  await expect(card('Other').locator('.ProseMirror')).toBeFocused()
  await caretSettled(page)
  await page.keyboard.press('End')
  await page.keyboard.type(' card')

  await rightClickIn(card(TEXT).locator('.block-static'), 4)
  await cardRow.click()
  // The picker has the keys, not the card behind it.
  const search = activeDialog(page).getByRole('searchbox')
  await expect(cardRow).toHaveCount(0)
  await expect(search).toBeFocused()
  await page.keyboard.type('rock')
  await expect(search).toHaveValue('rock')
  await pickRocket(page)
  const editor = card('morning').locator('.ProseMirror')
  await expect(editor).toHaveText(WITH_ROCKET)
  await expect(editor).toBeFocused()
  await page.keyboard.press('Control+z')
  await expect(editor).toHaveText(TEXT)
  await page.keyboard.press('Escape')

  // Escape gives the card its cursor back.
  await rightClickIn(card(TEXT).locator('.block-static'), 4)
  await cardRow.click()
  await expect(search).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(activeDialog(page)).toHaveCount(0)
  await expect(editor).toBeFocused()
  await page.keyboard.press('Escape')

  await rightClickIn(card(TEXT).locator('.block-static'), 4)
  await cardRow.click()
  await pickRocket(page)
  await page.keyboard.press('Escape')
  await reopenPage(page, TITLE)
  await expect(card(WITH_ROCKET)).toBeVisible()
  expect(await stored(page, pageId)).toEqual([WITH_ROCKET, 'Other card'])
})

test('the page title takes the emoji at the cursor, and keeps it @pages', async ({ page }) => {
  await waitForBoot(page)
  const { pageId } = await seedPage(page, TITLE, [[0, 'Body']])
  const saved = async () =>
    (await ipc<{ content: string }>(page, 'get_block', { blockId: pageId })).content
  await openPage(page, TITLE)
  const title = pageTitle(page)

  await rightClickIn(title, 2)
  await insertRow(page).click()
  await pickRocket(page)
  await page.keyboard.type('!')
  await page.keyboard.press('Enter')
  await expect.poll(saved).toBe('Em🚀!oji by menu')
  await reopenPage(page, 'Em🚀!oji by menu')
  await expect(title).toHaveText('Em🚀!oji by menu')
})

test('an emoji in the page title is undone, goes behind a selected word, and is left out by Escape @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await seedPage(page, TITLE, [[0, 'Body']])
  await openPage(page, TITLE)
  const title = pageTitle(page)

  await rightClickIn(title, 5)
  await insertRow(page).click()
  await pickRocket(page)
  await expect(title).toHaveText('Emoji🚀 by menu')
  await expect(title).toBeFocused()
  await page.keyboard.press('Control+z')
  await expect(title).toHaveText(TITLE)

  // Escape gives the cursor back where it was.
  await rightClickIn(title, 5)
  await insertRow(page).click()
  await expect(activeDialog(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.type('s')
  await expect(title).toHaveText('Emojis by menu')
  await page.keyboard.press('Backspace')

  // A selected word stays: the emoji goes behind it.
  await title.dblclick({ position: { x: 10, y: 10 } })
  await rightClickIn(title, 2)
  await insertRow(page).click()
  await pickRocket(page)
  await expect(title).toHaveText('Emoji🚀 by menu')
})

test('the menu of the page title cuts, copies and pastes @pages', async ({ page }) => {
  await waitForBoot(page)
  const { pageId } = await seedPage(page, TITLE, [[0, 'Body']])
  await openPage(page, TITLE)
  const title = pageTitle(page)

  // With text selected, its menu cuts and copies too, as the webview's does.
  await title.dblclick({ position: { x: 10, y: 10 } })
  await rightClickIn(title, 2)
  await page.getByRole('menuitem', { name: 'Cut', exact: true }).click()
  await expect(title).toHaveText(' by menu')
  expect(await readClipboard(page)).toBe('Emoji')
  await page.keyboard.press('End')
  await page.keyboard.type(' ')
  await page.evaluate(() =>
    document.activeElement?.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    ),
  )
  await page.getByRole('menuitem', { name: 'Paste', exact: true }).click()
  await expect(title).toHaveText(' by menu Emoji')
  await page.keyboard.press('Enter')
  await expect
    .poll(
      async () => (await ipc<{ content: string }>(page, 'get_block', { blockId: pageId })).content,
    )
    .toBe('by menu Emoji')
  await reopenPage(page, 'by menu Emoji')
  await expect(title).toHaveText('by menu Emoji')
})

test('a title that holds a link takes the emoji at its end @pages', async ({ page }) => {
  await waitForBoot(page)
  const { pageId: linked } = await seedPage(page, 'Linked', [])
  const { pageId } = await seedPage(page, `See [[${linked}]]`, [[0, 'Body']])
  await navigateToView(page, 'Pages')
  await page.getByText(/^See /).first().click()
  const title = pageTitle(page)
  await title.click({ button: 'right', position: { x: 10, y: 10 } })
  await insertRow(page).click()
  await pickRocket(page)
  await page.keyboard.press('Enter')
  await expect
    .poll(
      async () => (await ipc<{ content: string }>(page, 'get_block', { blockId: pageId })).content,
    )
    .toBe(`See [[${linked}]]🚀`)
})
