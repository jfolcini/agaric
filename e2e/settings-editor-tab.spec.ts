/**
 * E2E — Settings › Editor drives the editor: the Emoji picker switch gates the
 * inline `:` picker, and the allowed image domains a Load click adds can be
 * removed again. Both preferences live in the browser, so the mock shows them.
 */

import type { Page } from '@playwright/test'

import {
  expect,
  focusBlock,
  navigateToView,
  openPage,
  openSettingsTab,
  replaceEditorText,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'

const PAGE = 'Getting Started'

async function openEditorSettings(page: Page): Promise<void> {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'Editor')
}

test.describe('Settings › Editor @settings @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('the Emoji picker switch turns the `:` picker off and on again', async ({ page }) => {
    const popup = page.getByTestId('suggestion-popup')
    const emojiSwitch = page.getByRole('switch', { name: 'Emoji picker', exact: true })

    // Loads the emoji set, so the `:joy:` rule below would replace at once if it ran.
    await openPage(page, PAGE)
    await focusBlock(page)
    await page.keyboard.press('End')
    await page.keyboard.type(' :joy', { delay: 30 })
    await expect(popup.getByTestId('suggestion-item').first()).toBeVisible()
    await page.keyboard.press('Escape')

    await openEditorSettings(page)
    await emojiSwitch.click()
    await expect(emojiSwitch).toHaveAttribute('aria-checked', 'false')

    await openPage(page, PAGE)
    const editor = await focusBlock(page)
    await replaceEditorText(page, 'Alpha')
    await page.keyboard.type(' :joy:', { delay: 30 })
    await expect(editor).toHaveText('Alpha :joy:')
    await expect(popup).toHaveCount(0)
    await saveBlock(page, 'Escape')

    await openEditorSettings(page)
    await expect(emojiSwitch).toHaveAttribute('aria-checked', 'false')
    await emojiSwitch.click()
    await expect(emojiSwitch).toHaveAttribute('aria-checked', 'true')

    await openPage(page, PAGE)
    await focusBlock(page)
    await replaceEditorText(page, 'Alpha')
    await page.keyboard.type(' :joy', { delay: 30 })
    await expect(popup.getByTestId('suggestion-item').first()).toBeVisible()
  })

  test('Load remembers an image domain, and removing it in Settings asks again', async ({
    page,
  }) => {
    const url = 'https://images.example.com/cat.png'
    const host = 'images.example.com'
    // A 1x1 PNG, so the image loads without the network.
    await page.route(url, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
          'base64',
        ),
      }),
    )
    await openPage(page, PAGE)
    await focusBlock(page)
    await replaceEditorText(page, `pic ![a cat](${url}`)
    // The typed closing paren fires the image input rule.
    await page.keyboard.type(') done')
    await saveBlock(page)

    const block = page.getByTestId('sortable-block').first()
    const img = block.locator(`img[src="${url}"]`)
    await expect(img).toHaveCount(0)
    await block.getByTestId('image-load-button').click()
    await expect(img).toBeVisible()
    await expect(block.getByTestId('image-external-blocked')).toHaveCount(0)

    await openEditorSettings(page)
    const allowlist = page.getByTestId('external-image-allowlist')
    await expect(allowlist.getByText(host, { exact: true })).toBeVisible()
    await allowlist.getByRole('button', { name: `Remove ${host}`, exact: true }).click()
    await expect(allowlist).toHaveCount(0)

    await navigateToView(page, 'Journal')
    await openEditorSettings(page)
    await expect(page.getByTestId('settings-panel-editor')).toBeVisible()
    await expect(allowlist).toHaveCount(0)

    await openPage(page, PAGE)
    await expect(block.getByTestId('image-external-domain')).toHaveText(host)
    await expect(block.getByTestId('image-load-button')).toBeVisible()
    await expect(img).toHaveCount(0)
  })
})
