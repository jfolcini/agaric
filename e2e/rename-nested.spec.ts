// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeAlertDialog,
  expect,
  focusBlockById,
  holdEditor,
  ipc,
  navigateToView,
  openPage,
  openPageInNewTab,
  pageTitle,
  pickTagAction,
  test,
  waitForBoot,
} from './helpers'
import { openPageByTitle } from './page-mode'

/**
 * Renaming a page asks once whether the pages under it follow, and renaming a tag whether the tags
 * under it do. Titles are read back from the backend, and from the views opened after.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }

const addPage = (page: Page, content: string) =>
  ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content,
    spaceId: SCOPE.space_id,
  })

const addBlock = (page: Page, parentId: string | null, content: string, blockType = 'content') =>
  ipc<{ id: string }>(page, 'create_block', {
    blockType,
    content,
    parentId,
    index: null,
    scope: SCOPE,
    blockId: null,
  })

/** The titles of the space that contain one of `words`, in order. */
async function titles(page: Page, ...words: string[]): Promise<string[]> {
  const pages = await ipc<{ content: string | null }[]>(page, 'list_all_pages_in_space', {
    scope: SCOPE,
    tagIds: null,
  })
  return pages
    .map(({ content }) => content ?? '')
    .filter((title) => words.some((word) => title.includes(word)))
}

async function tagNames(page: Page, ...words: string[]): Promise<string[]> {
  const tags = await ipc<{ name: string }[]>(page, 'list_all_tags_in_space', { scope: SCOPE })
  return tags
    .map(({ name }) => name)
    .filter((name) => words.some((word) => name.includes(word)))
    .toSorted()
}

/** The tab of the page `title`: it shows the last part and holds the whole for the hover. */
const tab = (page: Page, title: string) =>
  page.getByRole('tablist', { name: 'Editor tabs' }).getByTitle(title, { exact: true })

const toast = (page: Page, text: string) =>
  page.locator('[data-sonner-toast]').getByText(text, { exact: true })

/** Pages with these titles. The first has a note: an empty page takes the focus once it is open. */
async function addPages(page: Page, ...added: string[]): Promise<void> {
  const [first = '', ...others] = added
  await addBlock(page, await addPage(page, first), 'Walk daily')
  for (const title of others) await addPage(page, title)
}

async function rename(page: Page, title: string): Promise<void> {
  await pageTitle(page).fill(title)
  await pageTitle(page).press('Enter')
}

const HEALTH = ['Health', 'Health/Meal plan', 'Health/Sleep', 'Health/Sleep/Naps']
const WELLNESS = ['Wellness', 'Wellness/Meal plan', 'Wellness/Sleep', 'Wellness/Sleep/Naps']

test.describe('Rename the pages and tags under a renamed one @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('renames the pages at every depth, and one undo and one redo take them all', async ({
    page,
  }) => {
    const health = await addPage(page, 'Health')
    await addBlock(page, health, `See [[${await addPage(page, 'Health/Meal plan')}]]`)
    await addPages(page, 'Health/Sleep', 'Health/Sleep/Naps', 'Healthy')
    await openPage(page, 'Health')
    const link = page.getByTestId('sortable-block').getByTestId('block-link-chip')
    await expect(link).toHaveAttribute('title', 'Health/Meal plan')
    await openPageInNewTab(page, 'Health/Sleep')
    await page.getByRole('tab', { name: 'Health', exact: true }).click()
    await expect(pageTitle(page)).toHaveText('Health')
    // Enter in the title goes on in the text, once the page is open.
    await expect(link).toBeVisible()
    await expect(page.getByRole('radiogroup', { name: 'Editing mode' })).toBeVisible()

    await rename(page, 'Wellness')
    const question = activeAlertDialog(page)
    await expect(question).toContainText('Rename the 3 pages under it too?')
    await expect(question.getByRole('listitem')).toHaveText([
      'Health/Meal plan → Wellness/Meal plan',
      'Health/Sleep → Wellness/Sleep',
      'Health/Sleep/Naps → Wellness/Sleep/Naps',
    ])
    await question.getByRole('button', { name: 'Rename 3 pages', exact: true }).click()

    await expect(toast(page, '4 pages renamed')).toBeVisible()
    expect(await titles(page, 'Health', 'Wellness')).toEqual(['Healthy', ...WELLNESS])
    // Enter went on in the block, which shows the whole name while it is written in.
    await expect(link).toHaveText('Wellness/Meal plan')
    await expect(tab(page, 'Wellness/Sleep')).toBeVisible()

    await page.keyboard.press('Control+z')
    await expect(pageTitle(page)).toHaveText('Health')
    await expect(link).toHaveText('Health/Meal plan')
    await expect(tab(page, 'Health/Sleep')).toBeVisible()
    expect(await titles(page, 'Health', 'Wellness')).toEqual([...HEALTH, 'Healthy'])

    await page.keyboard.press('Control+y')
    await expect(pageTitle(page)).toHaveText('Wellness')
    await expect(link).toHaveText('Wellness/Meal plan')
    await expect(tab(page, 'Wellness/Sleep')).toBeVisible()
    expect(await titles(page, 'Health', 'Wellness')).toEqual(['Healthy', ...WELLNESS])

    await navigateToView(page, 'Pages')
    await expect(page.locator('[data-page-title="Wellness/Sleep/Naps"]')).toBeVisible()
  })

  test('asks from the menu of a row in Pages too', async ({ page }) => {
    await addPages(page, ...HEALTH)
    await navigateToView(page, 'Pages')

    await page.locator('[data-page-title="Health"]').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Rename', exact: true }).click()
    const field = page.getByRole('dialog').getByRole('textbox')
    await field.fill('Wellness')
    await field.press('Enter')
    await activeAlertDialog(page)
      .getByRole('button', { name: 'Rename 3 pages', exact: true })
      .click()

    await expect(toast(page, '4 pages renamed')).toBeVisible()
    await expect(page.locator('[data-page-title="Wellness/Sleep/Naps"]')).toBeVisible()
    expect(await titles(page, 'Health', 'Wellness')).toEqual(WELLNESS)
  })

  test('a folder’s menu renames the pages in it, and Undo takes that back', async ({ page }) => {
    await addPages(page, 'Health/Meal plan', 'Health/Sleep/Naps', 'Healthy')
    await navigateToView(page, 'Pages')
    await page.locator('[data-page-folder="Health"]').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Rename', exact: true }).click()
    const field = page.getByRole('dialog').getByRole('textbox')
    await field.fill('Wellness')
    await field.press('Enter')

    await expect(toast(page, '2 pages renamed')).toBeVisible()
    await expect(page.locator('[data-page-title="Wellness/Sleep/Naps"]')).toBeVisible()
    await expect(page.locator('[data-page-folder="Health"]')).toHaveCount(0)
    const renamed = ['Wellness/Meal plan', 'Wellness/Sleep/Naps']
    expect(await titles(page, 'Health', 'Wellness')).toEqual(['Healthy', ...renamed])

    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(page.locator('[data-page-title="Health/Sleep/Naps"]')).toBeVisible()
    expect(await titles(page, 'Health', 'Wellness')).toEqual([
      'Health/Meal plan',
      'Health/Sleep/Naps',
      'Healthy',
    ])
  })

  test('typing in Rename in Pages gives the page a new name in its folder', async ({ page }) => {
    await addPages(page, 'Health/Sleep')
    await navigateToView(page, 'Pages')
    await page.locator('[data-page-title="Health/Sleep"]').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Rename', exact: true }).click()
    await expect(page.getByRole('dialog').getByRole('textbox')).toBeFocused()
    await page.keyboard.type('Rest')
    await page.keyboard.press('Enter')

    await expect(toast(page, 'Page renamed')).toBeVisible()
    await expect(page.locator('[data-page-title="Health/Rest"]')).toBeVisible()
    expect(await titles(page, 'Health')).toEqual(['Health/Rest'])
  })

  for (const width of [1280, 600]) {
    test(`Ctrl+Z leaves the rename alone while the question is open, ${width} px wide`, async ({
      page,
    }) => {
      await addPages(page, ...HEALTH)
      await openPage(page, 'Health')
      await page.setViewportSize({ width, height: 800 })
      await rename(page, 'Wellness')
      const question = page.locator('[data-question]')
      await expect(question).toContainText('Rename the 3 pages under it too?')

      await page.keyboard.press('Control+z')
      await question.getByRole('button', { name: 'Rename 3 pages', exact: true }).click()

      await expect(question).toHaveCount(0)
      await expect(pageTitle(page)).toHaveText('Wellness')
      await expect.poll(() => titles(page, 'Health', 'Wellness')).toEqual(WELLNESS)
    })
  }

  test('leaves the pages under it for "Only this page"', async ({ page }) => {
    await addPages(page, ...HEALTH)
    await openPage(page, 'Health')

    await rename(page, 'Wellness')
    await activeAlertDialog(page)
      .getByRole('button', { name: 'Only this page', exact: true })
      .click()

    await expect(activeAlertDialog(page)).toHaveCount(0)
    await navigateToView(page, 'Pages')
    expect(await titles(page, 'Health', 'Wellness')).toEqual([...HEALTH.slice(1), 'Wellness'])
  })

  test('leaves out a page whose new title is taken, and says so', async ({ page }) => {
    await addPages(page, ...HEALTH, 'Wellness/Sleep')
    await openPage(page, 'Health')

    await rename(page, 'Wellness')
    const question = activeAlertDialog(page)
    await expect(question.getByRole('listitem').last()).toHaveText(
      'Health/Sleep keeps its name: Wellness/Sleep exists already',
    )
    await question.getByRole('button', { name: 'Rename 2 pages', exact: true }).click()

    await expect(toast(page, '3 pages renamed')).toBeVisible()
    expect(await titles(page, 'Health', 'Wellness')).toEqual(['Health/Sleep', ...WELLNESS])
  })

  test('moves the pages under a page that moves under its old title', async ({ page }) => {
    await addPages(page, 'Health', 'Health/A', 'Health/Old/A')
    await openPage(page, 'Health')

    await rename(page, 'Health/Old')
    await activeAlertDialog(page)
      .getByRole('button', { name: 'Rename 2 pages', exact: true })
      .click()

    await expect(toast(page, '3 pages renamed')).toBeVisible()
    expect(await titles(page, 'Health')).toEqual(['Health/Old', 'Health/Old/A', 'Health/Old/Old/A'])
  })

  test('says the pages keep their names when an alias holds a new title', async ({ page }) => {
    await addPages(page, ...HEALTH)
    const other = await addPage(page, 'Rest')
    await ipc(page, 'set_page_aliases', { pageId: other, aliases: ['Wellness/Sleep'] })
    await openPage(page, 'Health')

    await rename(page, 'Wellness')
    await activeAlertDialog(page)
      .getByRole('button', { name: 'Rename 3 pages', exact: true })
      .click()

    await expect(
      toast(page, 'The pages under it keep their names: one of the new titles is taken'),
    ).toBeVisible()
    expect(await titles(page, 'Health', 'Wellness')).toEqual([...HEALTH.slice(1), 'Wellness'])
  })

  test('asks when the page is left right after typing', async ({ page }) => {
    await addPages(page, ...HEALTH)
    await openPage(page, 'Health')

    await pageTitle(page).fill('Wellness')
    await navigateToView(page, 'Tags')
    await activeAlertDialog(page)
      .getByRole('button', { name: 'Rename 3 pages', exact: true })
      .click()

    await expect(toast(page, '4 pages renamed')).toBeVisible()
    expect(await titles(page, 'Health', 'Wellness')).toEqual(WELLNESS)
  })

  test('gives the caret back to the notes, with what was typed', async ({ page }) => {
    const note = await addBlock(page, await addPage(page, 'Health'), 'Walk')
    await addPage(page, 'Health/Sleep')
    await openPage(page, 'Health')

    await pageTitle(page).fill('Wellness')
    const editor = await focusBlockById(page, note.id)
    await expect(activeAlertDialog(page)).toBeVisible()
    await page.keyboard.press('Escape')

    await expect(activeAlertDialog(page)).toHaveCount(0)
    await expect(editor).toBeFocused()
    await page.keyboard.type(' daily')
    await expect(editor).toContainText('daily')
  })

  test('gives the caret to the notes whose editor came behind the question', async ({ page }) => {
    const load = await holdEditor(page)
    const note = await addBlock(page, await addPage(page, 'Health'), 'Walk')
    await addPage(page, 'Health/Sleep')
    await openPage(page, 'Health')

    await pageTitle(page).fill('Wellness')
    await page.locator(`[data-testid="block-static"][data-block-id="${note.id}"]`).click()
    const question = activeAlertDialog(page)
    await expect(question).toBeFocused()
    load()
    await expect(page.locator('.block-active:not(:has(.ProseMirror))')).toHaveCount(0)
    await expect(question).toBeFocused()
    await page.keyboard.press('Escape')

    const editor = page.getByTestId('block-editor').locator('.ProseMirror')
    await expect(editor).toBeFocused()
    await page.keyboard.type('daily')
    await expect(editor).toContainText('daily')
  })

  test('renames the tags under a tag with their notes pages, from both places', async ({
    page,
  }) => {
    await addBlock(page, null, 'book', 'tag')
    const novel = await addBlock(page, null, 'Book/novel', 'tag')
    await ipc(page, 'create_tag_page', { tagId: novel.id })
    await navigateToView(page, 'Tags')
    await pickTagAction(page, 'book', 'Rename tag')
    const field = page.getByRole('dialog').getByRole('textbox')
    await field.fill('read')
    await field.press('Enter')
    const question = activeAlertDialog(page)
    await expect(question).toContainText('Rename the tag under it too?')
    await expect(question.getByRole('listitem')).toHaveText(['Book/novel → read/novel'])
    await question.getByRole('button', { name: 'Rename 1 tag', exact: true }).click()

    await expect(toast(page, '2 tags renamed')).toBeVisible()
    await expect(page.getByTestId('tag-item-read/novel')).toBeVisible()
    await expect.poll(() => tagNames(page, 'ook', 'read')).toEqual(['read', 'read/novel'])
    expect(await titles(page, 'Tag/')).toEqual(['Tag/read/novel'])

    await page.getByTestId('tag-item-read').click()
    await expect(pageTitle(page)).toHaveText('read')
    await rename(page, 'text')
    await question.getByRole('button', { name: 'Rename 1 tag', exact: true }).click()
    // It stays open until the rename is done; the first rename's toast can still be up.
    await expect(question).toHaveCount(0)
    await expect.poll(() => tagNames(page, 'read', 'text')).toEqual(['text', 'text/novel'])
    expect(await titles(page, 'Tag/')).toEqual(['Tag/text/novel'])

    await page.keyboard.press('Control+z')
    await expect(pageTitle(page)).toHaveText('read')
    await expect.poll(() => tagNames(page, 'read', 'text')).toEqual(['read', 'read/novel'])
    expect(await titles(page, 'Tag/')).toEqual(['Tag/read/novel'])
  })
  test('a tag in the block that Enter goes on in shows its new name', async ({ page }) => {
    const book = await addBlock(page, null, 'book', 'tag')
    const novel = await addBlock(page, null, 'book/novel', 'tag')
    const notes = await ipc<{ id: string }>(page, 'create_tag_page', { tagId: book.id })
    await addBlock(page, notes.id, `see #[${novel.id}] well`)
    await openPageByTitle(page, 'Tag/book')
    await rename(page, 'Tag/read')
    await activeAlertDialog(page).getByRole('button', { name: 'Rename 1 tag', exact: true }).click()
    await expect(page.getByTestId('block-editor').getByTestId('tag-ref-chip')).toHaveText(
      'read/novel',
    )
  })
})
