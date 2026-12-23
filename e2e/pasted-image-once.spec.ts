/**
 * A picture pasted into a block's text is drawn once, in the text. The block's
 * attachments still count it, and list it only where a caption, an alignment
 * or a size was set on the block: those belong to the attached copy.
 *
 * In `e2e/` because what is drawn is the frontend's: how many pictures, how
 * wide, and which press opens the full-screen view. That the bytes are stored
 * is `attachment-paste-roundtrip.spec.ts`, on the real backend.
 */
import type { Page } from '@playwright/test'

import { attachFile, expect, ipc, test, waitForBoot } from './helpers'
import { modeSwitch, openPageByTitle, seedPage } from './page-mode'

/** A picture wider than any column here, so a wrong width shows. */
async function widePng(page: Page): Promise<Buffer> {
  const url = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1600
    canvas.height = 400
    canvas.getContext('2d')?.fillRect(0, 0, 1600, 400)
    return canvas.toDataURL('image/png')
  })
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
}

const text = (value: string) => ({
  value_text: value,
  value_num: null,
  value_date: null,
  value_ref: null,
  value_bool: null,
})

/** A page of one block per entry, each holding `pasted.png`, its text made from the id. */
async function seedPictures(page: Page, title: string, lines: Array<(id: string) => string>) {
  const { ids } = await seedPage(
    page,
    title,
    lines.map(() => [0, 'x']),
  )
  const bytes = await widePng(page)
  for (const [i, line] of lines.entries()) {
    const blockId = ids[i] as string
    const { id } = await attachFile(page, blockId, 'pasted.png', 'image/png', bytes)
    await ipc(page, 'edit_block', { blockId, toText: line(id) })
  }
  return ids
}

test.describe('a pasted picture is drawn once @attachments @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('inside the column, opened full screen by one press, in block mode and page mode', async ({
    page,
  }) => {
    await seedPictures(page, 'One picture', [(id) => `![a cat](attachment:${id})`])
    await openPageByTitle(page, 'One picture')

    const badge = page.getByTestId('attachment-badge')
    const pictures = page.locator('main img:not(.ProseMirror-separator)')
    const open = page.getByRole('button', { name: 'Open image a cat in full screen', exact: true })
    const shown = page.getByTestId('lightbox-image')

    const expectOne = async (where: string, column: string) => {
      await expect(badge, where).toHaveAttribute('aria-label', '1 attachment')
      await expect(pictures, where).toHaveCount(1)
      await expect(pictures).toHaveAttribute('src', /^blob:/)
      const box = await page.locator(column).boundingBox()
      const picture = await pictures.boundingBox()
      if (box === null || picture === null) throw new Error(`${where}: nothing is laid out`)
      expect(picture.width, `${where}: the picture has a size`).toBeGreaterThan(200)
      expect(picture.x, `${where}: starts in the column`).toBeGreaterThanOrEqual(box.x)
      expect(picture.x + picture.width, `${where}: ends in the column`).toBeLessThanOrEqual(
        box.x + box.width,
      )
    }
    const expectOpens = async (closeBy: 'Escape' | 'backdrop') => {
      await pictures.hover()
      await open.click()
      await expect(shown).toBeVisible()
      if (closeBy === 'Escape') await page.keyboard.press('Escape')
      else await page.mouse.click(5, 5)
      await expect(shown).toHaveCount(0)
    }

    await expectOne('block mode', '[data-testid="block-static"]')
    await expectOpens('Escape')
    await expectOpens('backdrop')
    // Neither the press nor the backdrop's reached the block under them.
    await expect(page.getByTestId('block-editor')).toHaveCount(0)

    await page.setViewportSize({ width: 390, height: 844 })
    await expectOne('block mode, 390 px', '[data-testid="block-static"]')

    await page.setViewportSize({ width: 1280, height: 800 })
    await modeSwitch(page, 'Page').click()
    await expectOne('page mode', '.page-block-content')
    await expectOpens('Escape')
  })

  test('its full-screen button shows on hover and focus, and at rest on a touch screen', async ({
    page,
    browser,
  }) => {
    const button = (on: Page) =>
      on.getByRole('button', { name: 'Open image a cat in full screen', exact: true })
    await seedPictures(page, 'One picture', [(id) => `![a cat](attachment:${id})`])
    await openPageByTitle(page, 'One picture')
    await page.mouse.move(0, 0)
    await expect(button(page)).toHaveCSS('opacity', '0')
    await page.getByRole('img', { name: 'a cat' }).hover()
    await expect(button(page)).toHaveCSS('opacity', '1')
    await page.mouse.move(0, 0)
    await expect(button(page)).toHaveCSS('opacity', '0')
    await page.keyboard.press('Tab')
    await button(page).focus()
    await expect(button(page)).toHaveCSS('opacity', '1')

    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    })
    const phone = await context.newPage()
    await waitForBoot(phone)
    await seedPictures(phone, 'One picture', [(id) => `![a cat](attachment:${id})`])
    await openPageByTitle(phone, 'One picture')
    await expect(button(phone)).toHaveCSS('opacity', '1')
    await button(phone).tap()
    await expect(phone.getByTestId('lightbox-image')).toBeVisible()
    await expect(phone.getByTestId('block-editor')).toHaveCount(0)
    await context.close()
  })

  test('the attached copy stays where the text shows none, or the block set how it looks', async ({
    page,
  }) => {
    const picture = (id: string) => `![a cat](attachment:${id})`
    const ids = await seedPictures(page, 'Kept copies', [
      picture,
      (id) => `[a link](attachment:${id})`,
      (id) => `\`![a cat](attachment:${id})\``,
      picture,
      picture,
      picture,
    ])
    for (const [i, key, value] of [
      [3, 'image_caption', 'Our cat'],
      [4, 'image_alignment', 'center'],
      [5, 'image_width', '50'],
    ] as const) {
      await ipc(page, 'set_property', { blockId: ids[i], key, value: text(value) })
    }
    // Blocks mount near the viewport: all six are in it.
    await page.setViewportSize({ width: 1280, height: 4000 })
    await openPageByTitle(page, 'Kept copies')

    const copies = (root: string) =>
      page
        .locator(root)
        .evaluateAll((blocks) =>
          blocks.map(
            (block) => block.querySelectorAll('[data-testid="attachment-section"]').length,
          ),
        )
    await expect.poll(() => copies('[data-testid="sortable-block"]')).toEqual([0, 1, 1, 1, 1, 1])
    await modeSwitch(page, 'Page').click()
    await expect.poll(() => copies('[data-page-block]')).toEqual([0, 1, 1, 1, 1, 1])
  })

  test('in page mode, removing the picture from the text brings its attached copy back', async ({
    page,
  }) => {
    await seedPictures(page, 'Removed picture', [(id) => `See ![a cat](attachment:${id})`])
    await openPageByTitle(page, 'Removed picture')
    await modeSwitch(page, 'Page').click()
    const inText = page.locator('.page-block-content img[alt="a cat"]')
    const copy = page.locator('[data-testid="attachment-section"] img')
    await expect(inText).toHaveCount(1)
    await expect(copy).toHaveCount(0)

    await inText.click()
    await page.getByRole('button', { name: 'Remove image', exact: true }).click()
    await expect(inText).toHaveCount(0)
    await expect(copy).toHaveCount(1)
  })
})
