// @real-backend
import type { Locator, Page } from '@playwright/test'

import {
  activeAlertDialog,
  activeMenu,
  attachFile,
  childIds,
  drawnPng,
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  test,
  waitForBoot,
} from './helpers'
import { modeSwitch, openInPageMode, openPageByTitle, PAGE_EDITOR, seedPage } from './page-mode'

/**
 * A copy of a block shows the files attached to it, as its own: the block menu's *Copy* and
 * *Paste*, *Duplicate*, and the keys in page mode on another page. Each copy is then read on a
 * page opened again once its source was deleted for good.
 *
 * `REAL_BACKEND_SPECS`: the files of a copy, and what a purge does with the bytes two blocks
 * share, are the backend's.
 */

const TITLE = 'Files to copy'

const row = (page: Page, id: string): Locator =>
  page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)

/** A page with a block that holds a picture and, under it, one that holds a PDF, both shown. */
async function seedFiles(page: Page) {
  const { pageId, ids } = await seedPage(page, TITLE, [
    [0, 'photos'],
    [1, 'the map'],
    [0, 'last'],
  ])
  const [photos, map, last] = ids as [string, string, string]
  await attachFile(page, photos, 'beach.png', 'image/png', await drawnPng(page, 60, 40))
  await attachFile(page, map, 'map.pdf', 'application/pdf', '%PDF-1.4')
  await openPageByTitle(page, TITLE)
  await expectFiles(page, photos, map)
  return { pageId, photos, map, last }
}

/** Block `photos` draws the picture, once, and `map` under it shows the PDF. */
async function expectFiles(page: Page, photos: string, map: string): Promise<void> {
  const picture = row(page, photos).getByRole('img', { name: 'beach.png' })
  await expect(picture).toHaveCount(1)
  await expect(picture).toHaveJSProperty('naturalWidth', 60)
  await expect(row(page, map).getByText('map.pdf')).toBeVisible()
}

async function fromMenu(page: Page, id: string, item: RegExp): Promise<void> {
  await row(page, id).getByTestId('block-static').click({ button: 'right' })
  await activeMenu(page).getByRole('menuitem', { name: item }).click()
  await expect(activeMenu(page)).toHaveCount(0)
}

/** Delete block `id` for good, and every file nothing names any more. */
async function deleteForGood(page: Page, id: string): Promise<void> {
  await ipc(page, 'delete_block', { blockId: id })
  await navigateToView(page, 'Trash')
  await page.getByTestId('trash-empty-trash-btn').click()
  await activeAlertDialog(page).getByRole('button', { name: 'Empty Trash', exact: true }).click()
  await expect(page.getByTestId('trash-item')).toHaveCount(0)
}

test.describe('A copied block keeps its files @editor @attachments', () => {
  test.beforeEach(async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await waitForBoot(page)
  })

  for (const { by, copy, at } of [
    {
      by: 'Copy and Paste in the block menu',
      copy: async (page: Page, photos: string, last: string) => {
        await fromMenu(page, photos, /^Copy(?! (as|link))/)
        await fromMenu(page, last, /^Paste/)
      },
      at: 2,
    },
    {
      by: 'Ctrl+Shift+J',
      copy: async (page: Page, photos: string) => {
        await focusBlockById(page, photos)
        await page.keyboard.press('Control+Shift+J')
      },
      at: 1,
    },
  ]) {
    test(`made by ${by}: as its own, after its source is deleted for good too`, async ({
      page,
    }) => {
      const { pageId, photos, last } = await seedFiles(page)

      await copy(page, photos, last)

      await expect.poll(() => childIds(page, pageId)).toHaveLength(3)
      const copied = (await childIds(page, pageId))[at] as string
      const [map] = (await childIds(page, copied)) as [string]
      await expectFiles(page, copied, map)
      await deleteForGood(page, photos)
      await openPageByTitle(page, TITLE)
      expect(await childIds(page, pageId)).toHaveLength(2)
      await expectFiles(page, copied, map)
    })
  }

  test('cut by a highlight into another block, the first keeps its picture and the next takes its PDF', async ({
    page,
  }) => {
    const { pageId, photos, last } = await seedFiles(page)
    await page.evaluate(
      ([from, to]) => {
        const words = (id: string | undefined) => {
          const text = document.querySelector(`.block-static[data-block-id="${id}"]`) as Element
          return document.createTreeWalker(text, NodeFilter.SHOW_TEXT).nextNode() as Text
        }
        getSelection()?.setBaseAndExtent(words(from), 0, words(to), 2)
      },
      [photos, last],
    )
    await page.keyboard.press('Control+x')
    await expect.poll(() => childIds(page, pageId)).toEqual([photos])
    await page.keyboard.press('Escape')

    await fromMenu(page, photos, /^Paste/)

    await expect.poll(() => childIds(page, pageId)).toHaveLength(3)
    const [, pasted] = (await childIds(page, pageId)) as [string, string]
    const [map] = (await childIds(page, pasted)) as [string]
    await expect(row(page, map).getByText('map.pdf')).toBeVisible()
    await expect(row(page, photos).getByRole('img', { name: 'beach.png' })).toHaveCount(1)
    await expect(page.getByRole('img', { name: 'beach.png' })).toHaveCount(1)
  })

  test('cut in page mode with part of a later block, they stay blocks with their files', async ({
    page,
  }) => {
    const { pageId, photos, map, last } = await seedFiles(page)
    await modeSwitch(page, 'Page').click()
    const editor = page.locator(PAGE_EDITOR)
    await editor.getByText('photos').click()
    await page.keyboard.press('Home')
    await editor.getByText('last').click({ modifiers: ['Shift'], position: { x: 1, y: 8 } })
    await page.keyboard.press('Shift+ArrowRight')
    await page.keyboard.press('Control+x')
    await expect(editor.getByRole('img', { name: 'beach.png' })).toHaveCount(0)
    await page.keyboard.press('End')

    await page.keyboard.press('Control+v')

    await expect(editor.getByRole('img', { name: 'beach.png' })).toHaveJSProperty(
      'naturalWidth',
      60,
    )
    await expect(editor.getByText('map.pdf')).toBeVisible()
    await expect.poll(() => childIds(page, pageId)).toEqual([last, photos, expect.any(String)])
    expect(await childIds(page, photos)).toEqual([map])
  })

  test('pasted in page mode on another page, and one undo takes them back', async ({ page }) => {
    const { pageId, photos } = await seedFiles(page)
    const other = await seedPage(page, 'Files pasted', [[0, 'line']])
    await modeSwitch(page, 'Page').click()
    const editor = page.locator(PAGE_EDITOR)
    await expect(editor).toBeVisible()
    await editor.getByText('photos').click()
    await page.keyboard.press('Control+c')
    await openInPageMode(page, 'Files pasted', 1)
    await editor.getByText('line').click()
    await page.keyboard.press('End')

    await page.keyboard.press('Control+v')

    await expect.poll(() => childIds(page, other.pageId)).toHaveLength(2)
    await expect(editor.getByRole('img', { name: 'beach.png' })).toHaveJSProperty(
      'naturalWidth',
      60,
    )
    await expect(editor.getByText('map.pdf')).toBeVisible()
    await page.keyboard.press('Control+z')
    await expect.poll(() => childIds(page, other.pageId)).toHaveLength(1)
    expect(await ipc(page, 'list_attachments', { blockId: photos })).toHaveLength(1)
    expect(await childIds(page, pageId)).toHaveLength(2)
  })
})
