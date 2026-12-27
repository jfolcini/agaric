import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  blurEditors,
  expect,
  ipc,
  openPage,
  pasteText,
  readClipboard,
  reopenPage,
  test,
  waitForBoot,
} from './helpers'
import { openInPageMode, PAGE_EDITOR } from './page-mode'

/**
 * Linking to a heading by picking it after `[[Page#`, and a copied block
 * reference pasted where a reference was already begun, in block mode, page
 * mode and *Edit as Markdown*. What is stored is read back after leaving the
 * page and returning.
 */

const SPACE = SEED_IDS.SPACE_PERSONAL
const COPIED = SEED_IDS.BLOCK_GS_1

async function makePage(page: Page, title: string, contents: string[]): Promise<string[]> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SPACE,
  })
  const ids: string[] = []
  for (const content of contents) {
    const row = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: pageId,
      index: null,
      scope: { kind: 'active', space_id: SPACE },
    })
    ids.push(row.id)
  }
  return ids
}

const content = async (page: Page, blockId: string) =>
  (await ipc<{ content: string | null }>(page, 'get_block', { blockId })).content

const options = (page: Page) => page.getByTestId('suggestion-list').getByRole('option')

async function newBlock(page: Page, host: string): Promise<string> {
  await openPage(page, host)
  await page.getByRole('button', { name: 'Add block' }).click()
  const editing = page.locator('[data-testid="sortable-block"]:has([data-testid="block-editor"])')
  return (await editing.getAttribute('data-block-id')) as string
}

const blockEditor = (page: Page) =>
  page.locator('[data-testid="block-editor"] [contenteditable="true"]').first()

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test.describe('picking a heading after `[[Page#` @editor @pages', () => {
  test('lists the headings, narrows them, and refs the one picked', async ({ page }) => {
    const [, , tools] = await makePage(page, 'Garden', ['# Beds', 'plain', '## Tools and pots'])
    const id = await newBlock(page, 'Quick Notes')

    await page.keyboard.type('see [[Garde', { delay: 20 })
    await expect(page.getByText('Type # after a page’s name for its headings')).toBeVisible()
    await page.keyboard.type('#')
    await expect(options(page)).toHaveText([/Beds/, /Tools and pots/, /Garden/])
    await page.keyboard.type('pot', { delay: 20 })
    await expect(options(page)).toHaveText([/Tools and pots/])
    await page.keyboard.press('Enter')
    // Picked: the picker waits for the results of the last letter typed, and has the keys till then.
    await expect(options(page)).toHaveCount(0)
    await blurEditors(page)

    await expect.poll(() => content(page, id)).toBe(`see ((${tools}))`)
    await reopenPage(page, 'Quick Notes')
    await expect(
      page.locator(`[data-block-id="${id}"]`).getByTestId('block-ref-chip'),
    ).toContainText('Tools and pots')
  })

  test('links the page itself from the same list', async ({ page }) => {
    await makePage(page, 'Garden', ['# Beds'])
    const id = await newBlock(page, 'Quick Notes')
    await page.keyboard.type('[[Garden#', { delay: 20 })
    await expect(options(page)).toHaveText([/Beds/, /Garden/])
    await options(page).nth(1).click()
    await blurEditors(page)
    await expect.poll(() => content(page, id)).toMatch(/^\[\[[0-9A-Z]{26}\]\]$/)
  })

  test('`[[#` lists the headings of the page being edited', async ({ page }) => {
    const [beds] = await makePage(page, 'Garden', ['# Beds'])
    const id = await newBlock(page, 'Garden')
    await page.keyboard.type('[[#', { delay: 20 })
    await expect(options(page)).toHaveText([/Beds/])
    await page.keyboard.press('Enter')
    await blurEditors(page)
    await expect.poll(() => content(page, id)).toBe(`((${beds}))`)
  })

  test('works in page mode', async ({ page }) => {
    const [beds] = await makePage(page, 'Garden', ['# Beds'])
    const [host, last] = await makePage(page, 'Host', ['see', 'last'])
    await openInPageMode(page, 'Host', 2)
    await page.locator(`${PAGE_EDITOR} [data-page-block-id="${host}"] .page-block-content`).click()
    await page.keyboard.press('End')
    await page.keyboard.type(' [[Garden#', { delay: 20 })
    await expect(options(page)).toHaveText([/Beds/, /Garden/])
    await page.keyboard.press('Enter')
    await page.locator(`${PAGE_EDITOR} [data-page-block-id="${last}"] .page-block-content`).click()
    await expect.poll(() => content(page, host as string)).toBe(`see ((${beds}))`)
  })

  test('works in a canvas card, `[[#` too', async ({ page }) => {
    const [beds] = await makePage(page, 'Garden', ['# Beds'])
    const [host, plan] = await makePage(page, 'Board', ['see', '# Plan'])
    const { page_id: board } = await ipc<{ page_id: string }>(page, 'get_block', { blockId: host })
    await ipc(page, 'set_property', {
      blockId: board,
      key: 'canvas',
      value: { value_text: 'true' },
    })
    await openPage(page, 'Board')
    const card = page.getByTestId('canvas-card').first()
    await card.dblclick()
    await expect(card.locator('.ProseMirror')).toBeFocused()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' [[Garden#', { delay: 20 })
    await expect(options(page)).toHaveText([/Beds/, /Garden/])
    await page.keyboard.press('Enter')
    await page.keyboard.type(' [[#', { delay: 20 })
    await expect(options(page)).toHaveText([/Plan/])
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await expect.poll(() => content(page, host as string)).toBe(`see ((${beds})) ((${plan}))`)
  })

  test('writes the reference in Edit as Markdown', async ({ page }) => {
    const [beds] = await makePage(page, 'Garden', ['# Beds'])
    const [host] = await makePage(page, 'Host', ['see'])
    await openSource(page, 'Host')
    await page.keyboard.type(' [[Garden#', { delay: 20 })
    await expect(options(page)).toHaveText([/Beds/, /Garden/])
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'Save (1 change)' }).click()
    await expect.poll(() => content(page, host as string)).toBe(`see ((${beds}))`)
  })

  for (const [text, stores] of [
    ['![[Garden#', (id: string) => `{{embed ((${id}))}}`],
    ['see![[Garden#', (id: string) => `see!((${id}))`],
  ] as const) {
    test(`\`${text}\` in Edit as Markdown stores \`${stores('id')}\``, async ({ page }) => {
      const [beds] = await makePage(page, 'Garden', ['# Beds'])
      const [host] = await makePage(page, 'Host', ['old'])
      await openSource(page, 'Host')
      await pressUntil(page, ['Shift+Home'], ({ from, to }) => from < to)
      await page.keyboard.type(text, { delay: 20 })
      await expect(options(page)).toHaveText([/Beds/, /Garden/])
      await page.keyboard.press('Enter')
      await page.getByRole('button', { name: 'Save (1 change)' }).click()
      await expect.poll(() => content(page, host as string)).toBe(stores(beds as string))
    })
  }
})

async function openSource(page: Page, title: string): Promise<void> {
  await openPage(page, title)
  await page.getByRole('button', { name: 'Page actions' }).click()
  await page.getByRole('menuitem', { name: 'Edit as Markdown' }).click()
  // The buffer focuses itself once it is ready; keys sent before then are lost.
  await expect(page.getByTestId('page-source-editor')).toBeFocused()
  await pressUntil(page, ['Control+Home', 'End'], ({ to }) => to > 1)
}

/**
 * Press `keys` until the buffer's own selection is the one meant: just after
 * focus ProseMirror writes its selection back to the DOM, which undoes a move
 * it has not read yet.
 */
async function pressUntil(
  page: Page,
  keys: string[],
  reached: (selection: { from: number; to: number }) => boolean,
): Promise<void> {
  await expect(async () => {
    for (const key of keys) await page.keyboard.press(key)
    const selection = await page.getByTestId('page-source-editor').evaluate((dom) => {
      const { from, to } = (
        dom as unknown as { editor: { state: { selection: { from: number; to: number } } } }
      ).editor.state.selection
      return { from, to }
    })
    expect(reached(selection)).toBe(true)
  }).toPass()
}

test.describe('a copied block reference @editor @pages', () => {
  test('pasted after `((` or `[[`, or typed out, is the reference alone', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await page.locator(`[data-block-id="${COPIED}"]`).first().click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Copy as' }).click()
    await page.getByRole('menuitem', { name: 'Block reference' }).click()
    const copied = `((${COPIED}))`
    await expect.poll(() => readClipboard(page)).toBe(copied)

    for (const opened of ['((', '[[']) {
      const id = await newBlock(page, 'Quick Notes')
      await page.keyboard.type(`see ${opened}`, { delay: 20 })
      await pasteText(blockEditor(page), copied)
      await blurEditors(page)
      await expect.poll(() => content(page, id)).toBe(`see ${copied}`)
    }

    const typed = await newBlock(page, 'Quick Notes')
    await page.keyboard.type(`see ${copied}`, { delay: 5 })
    await blurEditors(page)
    await expect.poll(() => content(page, typed)).toBe(`see ${copied}`)
    await reopenPage(page, 'Quick Notes')
    await expect(
      page.locator(`[data-block-id="${typed}"]`).getByTestId('block-ref-chip'),
    ).toHaveCount(1)
  })

  test('pasted after `((` in page mode and in Edit as Markdown is the reference alone', async ({
    page,
  }) => {
    const copied = `((${COPIED}))`
    const [host, last] = await makePage(page, 'Host', ['see', 'last'])
    await openInPageMode(page, 'Host', 2)
    const line = page.locator(`${PAGE_EDITOR} [data-page-block-id="${host}"] .page-block-content`)
    await line.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' ((', { delay: 20 })
    await pasteText(page.locator(PAGE_EDITOR), copied)
    await page.locator(`${PAGE_EDITOR} [data-page-block-id="${last}"] .page-block-content`).click()
    await expect.poll(() => content(page, host as string)).toBe(`see ${copied}`)

    const [other] = await makePage(page, 'Other', ['see'])
    await openSource(page, 'Other')
    await page.keyboard.type(' ((', { delay: 20 })
    await pasteText(page.getByTestId('page-source-editor'), copied)
    await page.getByRole('button', { name: 'Save (1 change)' }).click()
    await expect.poll(() => content(page, other as string)).toBe(`see ${copied}`)
  })
})
