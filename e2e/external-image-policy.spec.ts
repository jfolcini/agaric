/**
 * E2E for #1492 — external-image load policy: the default Click placeholder,
 * and each option of the Settings › Editor select.
 *
 * Under the default `click` policy with an empty allowlist, an external
 * `![](https://host/x.png)` must render the privacy PLACEHOLDER showing the
 * source domain — and crucially must NOT mount a real `<img src="https://…">`
 * (no `<img>` = no network request to the third party). This is the
 * app-enforced privacy guarantee that backstops the widened CSP `img-src`.
 *
 * The click → load transition (host added to the allowlist, image then loads)
 * is covered exhaustively by the GatedImage unit tests; here we assert the
 * at-rest static render in a real browser, the part the unit tests can't reach.
 *
 * Authoring path mirrors image-node.spec.ts: type the markdown, blur to
 * serialize, and the static RichContentRenderer re-parses + renders.
 */
import type { Page } from '@playwright/test'

import {
  chooseSelectOption,
  expect,
  focusBlock,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  openSettingsTab,
  replaceEditorText,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'
import { modeSwitch, openPageByTitle, PAGE_EDITOR, seedPage } from './page-mode'

// A genuinely external host (never resolved — no <img> is mounted for it under
// the default click policy, so nothing is fetched).
const EXTERNAL_URL = 'https://images.example.com/cat.png'
const EXTERNAL_HOST = 'images.example.com'

test.describe('external image policy — default click (#1492) @attachments @settings', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await expect(page.locator('[data-testid="sortable-block"]').first()).toBeVisible()
  })

  test('an external image shows the domain placeholder, not an <img src=https…>', async ({
    page,
  }) => {
    const editor = await focusBlock(page)
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Delete')
    await editor.pressSequentially(`pic ![a cat](${EXTERNAL_URL}) done`)

    await saveBlock(page)

    const block = page.locator('[data-testid="sortable-block"]').first()

    // The privacy placeholder is shown with the source domain.
    const blocked = block.locator('[data-testid="image-external-blocked"]')
    await expect(blocked).toBeVisible({ timeout: 10_000 })
    await expect(block.locator('[data-testid="image-external-domain"]')).toHaveText(EXTERNAL_HOST)
    // A Load affordance exists in click mode.
    await expect(block.locator('[data-testid="image-load-button"]')).toBeVisible()

    // CRITICAL privacy property: NO real <img> carrying the external src is
    // mounted, so the third party is never contacted.
    await expect(block.locator(`img[src="${EXTERNAL_URL}"]`)).toHaveCount(0)

    // Surrounding text survived the round-trip.
    await expect(block).toContainText('pic')
    await expect(block).toContainText('done')
  })
})

// A 1x1 transparent PNG, served for EXTERNAL_URL so the policy tests below load
// a real image without touching the network.
const PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
)

async function setImagePolicy(page: Page, option: string): Promise<void> {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Editor')
  await chooseSelectOption(page, 'External images', option)
}

test.describe('external image policy — Settings › Editor select (#5733) @attachments @settings', () => {
  test.beforeEach(async ({ page }) => {
    await page.route(EXTERNAL_URL, (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL_PNG }),
    )
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    await replaceEditorText(page, `pic ![a cat](${EXTERNAL_URL}`)
    // The typed closing paren fires the image input rule.
    await page.keyboard.type(') done')
    await saveBlock(page)
    await expect(page.getByTestId('image-external-blocked')).toBeVisible()
  })

  test('Always load mounts the <img>; Ask each time brings the placeholder back', async ({
    page,
  }) => {
    const block = page.locator('[data-testid="sortable-block"]').first()

    await setImagePolicy(page, 'Always load')
    await openPage(page, 'Getting Started')
    const img = block.locator(`img[src="${EXTERNAL_URL}"]`)
    await expect(img).toBeVisible()
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1)

    await setImagePolicy(page, 'Ask each time (recommended)')
    await openPage(page, 'Getting Started')
    await expect(block.getByTestId('image-external-domain')).toHaveText(EXTERNAL_HOST)
    await expect(block.getByTestId('image-load-button')).toBeVisible()
  })

  test('Never load shows the blocked placeholder with no Load button', async ({ page }) => {
    const block = page.locator('[data-testid="sortable-block"]').first()

    await setImagePolicy(page, 'Never load')
    await openPage(page, 'Getting Started')
    await expect(block.getByTestId('image-external-domain')).toHaveText(EXTERNAL_HOST)
    await expect(block.getByTestId('image-external-blocked-note')).toBeVisible()
  })
})

test.describe('a withheld external image is never requested @attachments @settings @editor @pages @canvas', () => {
  const content = `pic ![a cat](${EXTERNAL_URL}) done`

  for (const policy of ['Ask each time (recommended)', 'Never load']) {
    test(`${policy}: not by an editor opening or closing on it`, async ({ page }) => {
      const requested: string[] = []
      let step = ''
      await page.route(EXTERNAL_URL, (route) => {
        requested.push(step)
        // Not answered: a cached image would hide the next step's request.
        return route.abort()
      })
      await waitForBoot(page)
      const { ids } = await seedPage(page, 'Withheld', [
        [0, content],
        [0, 'next'],
      ])
      const canvas = await seedPage(page, 'Picture board', [[0, content]])
      await ipc(page, 'set_property', {
        blockId: canvas.pageId,
        key: 'canvas',
        value: { value_text: 'true' },
      })
      await ipc(page, 'set_property', {
        blockId: canvas.ids[0],
        key: 'canvas_rect',
        value: { value_text: '[0,0,240,120]' },
      })
      await setImagePolicy(page, policy)
      await openPageByTitle(page, 'Withheld')
      const main = page.locator('main')
      const withheld = page.getByTestId('image-external-blocked')
      await expect(withheld).toBeVisible()

      step = 'a block takes focus'
      await focusBlockById(page, ids[0] as string)
      await expect(page.getByTestId('block-editor').locator(withheld)).toBeVisible()
      step = 'the editor moves to the next block'
      await focusBlockById(page, ids[1] as string)
      await expect(withheld).toBeVisible()
      step = 'the block is left'
      await focusBlockById(page, ids[0] as string)
      await saveBlock(page)
      await expect(withheld).toBeVisible()

      step = 'page mode opens'
      await modeSwitch(page, 'Page').click()
      await expect(page.locator(PAGE_EDITOR).locator(withheld)).toBeVisible()
      step = 'page mode closes'
      await modeSwitch(page, 'Blocks').click()
      await expect(page.locator(PAGE_EDITOR)).toHaveCount(0)
      await expect(withheld).toBeVisible()

      step = 'the page is left while a block is edited'
      await focusBlockById(page, ids[0] as string)
      await openPageByTitle(page, 'Picture board')
      const card = main.getByTestId('canvas-card')
      await expect(card.locator(withheld)).toBeVisible()
      step = 'a canvas card is edited'
      await card.dblclick()
      await expect(card.locator('.ProseMirror').locator(withheld)).toBeVisible()
      step = 'the canvas is left while a card is edited'
      await openPageByTitle(page, 'Withheld')
      await expect(withheld).toBeVisible()

      expect(requested).toEqual([])
    })
  }
})
