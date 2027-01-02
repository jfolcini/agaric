import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeAlertDialog,
  expect,
  focusBlock,
  ipc,
  navigateToView,
  openPage,
  openPageInNewTab,
  pageTitle,
  renderedFrame,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'
import { openInPageMode } from './page-mode'

/** After a key has taken away what had the focus, the next key goes on from the place beside it. */
test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test('a block deleted from its menu leaves the arrow keys at the block before it @editor', async ({
  page,
}) => {
  await openPage(page, 'Getting Started')
  const rows = page.getByTestId('block-tree').getByRole('listitem')
  const id = (index: number) => rows.nth(index).getAttribute('data-block-id')
  const [second, third] = [await id(1), await id(2)]
  await rows.nth(1).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^Delete/ }).press('Enter')
  await expect(page.locator(`[data-block-id="${second}"]`)).toHaveCount(0)
  await expect(rows.first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(rows.nth(1)).toBeFocused()
  await expect(rows.nth(1)).toHaveAttribute('data-block-id', third ?? '')
})

test('so do several blocks deleted from the menu @editor', async ({ page }) => {
  await openPage(page, 'Getting Started')
  const rows = page.getByTestId('block-tree').getByRole('listitem')
  const count = await rows.count()
  await rows.nth(1).click({ modifiers: ['ControlOrMeta'] })
  await rows.nth(2).click({ modifiers: ['ControlOrMeta'] })
  await rows.nth(2).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^Delete/ }).press('Enter')
  await expect(rows).toHaveCount(count - 2)
  await expect(rows.first()).toBeFocused()
})

test('Delete closes one tab after another @pages', async ({ page }) => {
  await openPage(page, 'Getting Started')
  await openPageInNewTab(page, 'Projects')
  await openPageInNewTab(page, 'Meetings')
  const tabs = page.getByRole('tablist').first().getByRole('tab')
  await expect(tabs).toHaveCount(3)
  await tabs.last().focus()
  await page.keyboard.press('Delete')
  await expect(tabs).toHaveCount(2)
  await expect(tabs.last()).toBeFocused()
  await page.keyboard.press('Delete')
  await expect(tabs).toHaveCount(0)
})

test('a removed filter hands its focus to the next, and the last to Add filter @pages', async ({
  page,
}) => {
  await navigateToView(page, 'Pages')
  const remove = page.getByRole('button', { name: /^Remove filter/ })
  await page.getByRole('button', { name: 'Add filter' }).click()
  await page.getByRole('button', { name: 'Empty page' }).click()
  await expect(remove).toHaveCount(2)
  await remove.first().focus()
  await page.keyboard.press('Enter')
  await expect(remove).toHaveCount(1)
  await expect(remove).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Add filter' })).toBeFocused()
})

test('Enter restores one row of the Trash after another, and never deletes one @pages', async ({
  page,
}) => {
  const contents = ['one', 'two', 'three', 'four'].map((n) => ({ content: `Trashed ${n}` }))
  const ids = await seedSearchBlocks(page, contents)
  for (const blockId of ids) await ipc(page, 'delete_block', { blockId })
  await navigateToView(page, 'Trash')
  const rows = page.getByTestId('trash-item')
  await expect(rows).toHaveCount(4)
  await rows.nth(1).getByTestId('trash-restore-btn').focus()
  await page.keyboard.press('Enter')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(1).getByTestId('trash-restore-btn')).toBeFocused()

  // *Delete for good* asks first: its row is gone once the dialog closes.
  await rows.nth(2).getByTestId('trash-purge-btn').focus()
  await page.keyboard.press('Enter')
  await activeAlertDialog(page).getByRole('button', { name: 'Delete for good' }).press('Enter')
  await expect(rows).toHaveCount(2)
  await expect(rows.last().getByTestId('trash-purge-btn')).toBeFocused()
})

test('a button scrolled out of the Trash leaves the list where the wheel took it, and one still drawn knows its row @pages', async ({
  page,
}) => {
  const contents = Array.from({ length: 40 }, (_, n) => ({ content: `Trashed ${n}` }))
  const blockIds = await seedSearchBlocks(page, contents)
  await ipc(page, 'delete_blocks_by_ids', { blockIds })
  await navigateToView(page, 'Trash')
  const rows = page.getByTestId('trash-item')
  const list = page.getByRole('grid')
  const top = () => list.evaluate((el) => el.scrollTop)
  await rows.nth(1).getByTestId('trash-purge-btn').focus()
  await page.keyboard.press('Enter')
  await expect(activeAlertDialog(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(rows.nth(1).getByTestId('trash-purge-btn')).toBeFocused()
  // The wheel turns nothing until the dialog has faded out.
  await expect(activeAlertDialog(page)).toHaveCount(0)
  await list.hover()
  for (let at = 300; at <= 1500; at += 300) {
    await page.mouse.wheel(0, 300)
    await expect.poll(top).toBe(at)
  }

  // In the middle of what is drawn; the wheel then takes rows off above it and the key acts on it.
  const drawn = await rows.count()
  const middle = rows.nth(Math.floor(drawn / 2))
  const index = Number(await middle.getAttribute('data-index'))
  await middle.getByTestId('trash-restore-btn').focus()
  const before = await top()
  await page.mouse.wheel(0, 150)
  await expect.poll(top).toBe(before + 150)
  const after = await page.locator(`[data-index="${index + 1}"]`).getAttribute('id')
  await page.keyboard.press('Enter')
  await expect(page.locator(`#${after}`).getByTestId('trash-restore-btn')).toBeFocused()
})

test('the Agenda takes the arrow keys as it opens @journal', async ({ page }) => {
  await navigateToView(page, 'Agenda')
  const rows = page.locator('.agenda-results [data-row-index]')
  await expect(rows.first()).toBeVisible()
  await expect(page.locator('.agenda-results')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(rows.first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(rows.nth(1)).toBeFocused()
})

test('Shift+F10 in Pages opens the menu of the row the arrows are on @pages', async ({ page }) => {
  await navigateToView(page, 'Pages')
  const grid = page.getByRole('grid')
  await grid.focus()
  await page.keyboard.press('ArrowDown')
  await expect(grid).toHaveCSS('outline-style', 'none')
  const current = page.locator('.list-cursor')
  await page.keyboard.press('Shift+F10')
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await expect(current).toHaveAttribute('data-state', 'open')
  await page.keyboard.press('Escape')
  await expect(grid).toBeFocused()
})

test('Back opens the line that was being written, at its caret, and not one left with Esc @editor', async ({
  page,
}) => {
  await openPage(page, 'Getting Started')
  const editor = await focusBlock(page, 1)
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  const written = (await editor.textContent()) ?? ''
  await page.getByRole('button', { name: 'Go to…' }).click()
  await page.getByTestId('command-palette-input').fill('Projects')
  await page
    .getByTestId('command-palette')
    .getByRole('option', { name: 'Projects' })
    .first()
    .click()
  await expect(pageTitle(page)).toHaveText('Projects')
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(editor).toBeFocused()
  await page.keyboard.type('XY')
  await expect(editor).toHaveText(`${written.slice(0, 2)}XY${written.slice(2)}`)

  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+Alt+ArrowRight')
  await expect(pageTitle(page)).toHaveText('Projects')
  await page.keyboard.press('Control+Alt+ArrowLeft')
  await expect(pageTitle(page)).toHaveText('Getting Started')
  await expect(page.getByTestId('block-tree').getByRole('listitem').first()).toBeVisible()
  await expect(editor).toHaveCount(0)
})

test('Back to a page that had been scrolled on goes to the place, and opens no line @editor', async ({
  page,
}) => {
  await openPage(page, 'Projects')
  const contents = Array.from({ length: 60 }, (_, n) => ({
    content: `Line ${n}`,
    parentId: SEED_IDS.PAGE_GETTING_STARTED,
  }))
  await seedSearchBlocks(page, contents)
  await openPage(page, 'Getting Started')
  const editor = await focusBlock(page, 1)
  const scroller = page.locator('#main-content')
  const top = () => scroller.evaluate((el) => el.scrollTop)
  await editor.hover()
  await page.mouse.wheel(0, 1000)
  await expect.poll(top).toBe(1000)
  // The place is kept once the scroller has rested.
  const atTop = await page.getByText('Line 30', { exact: true }).boundingBox()
  await navigateToView(page, 'Pages')
  await page.keyboard.press('Control+Alt+ArrowLeft')
  await expect(pageTitle(page)).toHaveText('Getting Started')
  await expect
    .poll(async () => (await page.getByText('Line 30', { exact: true }).boundingBox())?.y)
    .toBe(atTop?.y)
  await renderedFrame(page)
  await renderedFrame(page)
  await expect(editor).toHaveCount(0)
  expect(await top()).toBe(1000)
})

test('after Back, a block left for the title stays closed @editor', async ({ page }) => {
  await openPage(page, 'Getting Started')
  await navigateToView(page, 'Pages')
  await page.keyboard.press('Control+Alt+ArrowLeft')
  await expect(pageTitle(page)).toHaveText('Getting Started')
  const editor = await focusBlock(page, 1)
  await pageTitle(page).click()
  await renderedFrame(page)
  await renderedFrame(page)
  await expect(pageTitle(page)).toBeFocused()
  await expect(editor).toHaveCount(0)
})

test('Alt+F10 goes to the formatting bar, or to the bubble over a selection, and Esc back @editor', async ({
  page,
}) => {
  await openPage(page, 'Getting Started')
  const editor = await focusBlock(page, 0)
  await page.keyboard.press('Alt+F10')
  await expect(page.getByTestId('formatting-toolbar').locator(':focus')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(editor).toBeFocused()

  // An open list of commands keeps the keys.
  await page.keyboard.type(' /')
  const commands = page.getByTestId('suggestion-list')
  await expect(commands).toBeVisible()
  await page.keyboard.press('Alt+F10')
  await expect(editor).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(commands).toHaveCount(0)

  await page.keyboard.press('Shift+Home')
  const bubble = page.getByTestId('selection-bubble-menu')
  await expect(bubble).toBeVisible()
  await page.keyboard.press('Alt+F10')
  await expect(bubble.getByRole('button', { name: 'Bold' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(editor).toBeFocused()
  await expect(bubble).toBeVisible()

  // The colours close back to the text as well, from where the key works again.
  await page.keyboard.press('Alt+F10')
  await bubble.getByRole('button', { name: 'Highlight colour' }).press('Enter')
  await expect(page.getByTestId('highlight-color-picker').locator(':focus')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(editor).toBeFocused()
  await expect(bubble).toBeVisible()
})

test('Alt+F10 goes to the bar in page mode too, and Esc back to the text @editor @pages', async ({
  page,
}) => {
  await openInPageMode(page, 'Getting Started', 5)
  const text = page.getByTestId('page-mode-editor')
  await text.locator('p').first().click()
  await page.keyboard.press('Alt+F10')
  await expect(page.getByTestId('formatting-toolbar').locator(':focus')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(text).toBeFocused()
})

test('the ring of a tag in a line of History is whole @pages', async ({ page }) => {
  const [first] = await seedSearchBlocks(page, [{ content: 'Before' }])
  await ipc(page, 'edit_block', {
    blockId: first,
    toText: `Ask #[${SEED_IDS.TAG_WORK}] first`,
  })
  await navigateToView(page, 'History')
  const tag = page.locator('.history-item-preview .tag-ref-chip').first()
  await page.keyboard.press('Shift')
  await tag.focus()
  // The line clips what stands out of it, so the 3 px ring starts 3 px inside the tag.
  await expect(tag).toHaveCSS('outline', /3px solid/)
  await expect(tag).toHaveCSS('outline-offset', '-3px')
})
