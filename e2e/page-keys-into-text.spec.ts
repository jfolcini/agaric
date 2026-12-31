// @real-backend
/**
 * A page from the keyboard: opened by name, Enter writes in it, and its title is a line above its
 * text that Enter and the arrows leave and reach. In both editing modes, since each has an editor
 * and keys of its own. What is typed is read back, never the focus alone.
 */
import type { Locator, Page } from '@playwright/test'

import { deleteBlockViaContextMenu, expect, ipc, pageTitle, test, waitForBoot } from './helpers'
import {
  type SeededPage,
  backendTexts,
  openInPageMode,
  openPageByTitle,
  seedPage,
} from './page-mode'

const TITLE = 'Garden'
const main = (page: Page): Locator => page.locator('#main-content')

/** Types `text` on the way into the page's text. That opens later: it keeps letters, no other key. */
async function write(page: Page, text: string): Promise<void> {
  await page.keyboard.type(text)
  await expect(main(page).locator('.ProseMirror')).toContainText(text)
}

const storedTitle = async (page: Page, { pageId }: SeededPage): Promise<string | null> =>
  (await ipc<{ content: string | null }>(page, 'get_block', { blockId: pageId })).content

for (const mode of ['Blocks', 'Page'] as const) {
  const open = (page: Page): Promise<void> =>
    mode === 'Page' ? openInPageMode(page, TITLE, 2) : openPageByTitle(page, TITLE)

  test.describe(`${mode} mode @pages @editor`, () => {
    let garden: SeededPage
    test.beforeEach(async ({ page }) => {
      await waitForBoot(page)
      garden = await seedPage(page, TITLE, [
        [0, 'roses'],
        [0, 'herbs'],
      ])
      await open(page)
    })

    test('Enter in the title saves it and goes on in the text', async ({ page }) => {
      await pageTitle(page).click()
      await page.keyboard.press('End')
      await page.keyboard.type(' plan')
      await page.keyboard.press('Enter')
      await write(page, 'red ')
      await page.keyboard.press('Escape')

      await expect.poll(() => backendTexts(page, garden.pageId)).toEqual(['red roses', 'herbs'])
      expect(await storedTitle(page, garden)).toBe('Garden plan')
    })

    test('Down goes from the title into the text, and Up back', async ({ page }) => {
      await pageTitle(page).click()
      await page.keyboard.press('ArrowDown')
      await write(page, 'red ')
      await page.keyboard.press('ArrowUp')
      await expect(pageTitle(page)).toBeFocused()
      await page.keyboard.type(' plan')
      await page.keyboard.press('Enter')

      await expect.poll(() => storedTitle(page, garden)).toBe('Garden plan')
      expect(await backendTexts(page, garden.pageId)).toEqual(['red roses', 'herbs'])
    })

    test('Down in the title steps over an embed the page starts with', async ({ page }) => {
      const [roses, herbs] = garden.ids
      const { pageId } = await seedPage(page, 'Embeds', [
        [0, `{{embed ((${roses}))}}`],
        [1, 'hidden'],
        [0, `{{embed ((${herbs}))}}`],
        [0, 'thyme'],
      ])
      await (mode === 'Page' ? openInPageMode(page, 'Embeds', 4) : openPageByTitle(page, 'Embeds'))
      await expect(page.getByTestId('embed-container')).toHaveCount(2)
      await page.getByTestId('collapse-toggle').first().press('Enter')
      await expect(page.getByText('hidden', { exact: true })).toBeHidden()
      await pageTitle(page).click()
      await page.keyboard.press('ArrowDown')
      await write(page, 'wild ')
      await expect(page.getByTestId('embed-container')).toHaveCount(2)
      await page.keyboard.press('Escape')
      await expect.poll(async () => (await backendTexts(page, pageId)).at(-1)).toBe('wild thyme')
    })

    test('Ctrl+K on a button of an embed opens the palette', async ({ page }) => {
      test.skip(mode === 'Blocks', 'No embed is drawn in the editor.')
      await seedPage(page, 'Embeds', [
        [0, `{{embed ((${garden.ids[0]}))}}`],
        [0, 'thyme'],
      ])
      await openInPageMode(page, 'Embeds', 2)
      await page.getByTestId('embed-container').getByRole('button').first().focus()
      await page.keyboard.press('Control+k')
      await expect(page.getByRole('dialog').locator('[cmdk-input]')).toBeFocused()
    })

    test('Enter writes in the first block of a page nothing on has the focus', async ({ page }) => {
      await openPageByTitle(page, 'Quick Notes')
      await openPageByTitle(page, TITLE)
      const text = mode === 'Page' ? '.ProseMirror' : '[data-testid="block-static"]'
      await expect(main(page).locator(text).first()).toContainText('roses')
      // No caret comes by itself: it would bring up a phone's keyboard, and take Space.
      await expect(main(page)).toBeFocused()

      await page.keyboard.press('Enter')
      await write(page, 'red ')
      await page.keyboard.press('Escape')
      await expect.poll(() => backendTexts(page, garden.pageId)).toEqual(['red roses', 'herbs'])
    })
  })
}

test.describe('the title and the page by keyboard @pages @editor', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Escape in the title takes back what was typed and leaves it', async ({ page }) => {
    const garden = await seedPage(page, TITLE, [[0, 'roses']])
    await openPageByTitle(page, TITLE)
    await pageTitle(page).click()
    await page.keyboard.type('oops')
    await page.keyboard.press('Escape')
    await expect(pageTitle(page)).toHaveText(TITLE)
    await expect(pageTitle(page)).not.toBeFocused()

    // Gone, not kept for the next one who leaves the title.
    await pageTitle(page).click()
    await page.keyboard.press('Enter')
    await write(page, 'red ')
    await page.keyboard.press('Escape')
    await expect.poll(() => backendTexts(page, garden.pageId)).toEqual(['red roses'])
    expect(await storedTitle(page, garden)).toBe(TITLE)
  })

  test('Down goes through a title of several lines before it leaves', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 900 })
    const title = 'What to plant in the garden behind the house before the first frost comes again'
    await seedPage(page, title, [[0, 'roses']])
    await openPageByTitle(page, title)
    await pageTitle(page).click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowDown')
    await expect(pageTitle(page)).toBeFocused()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.press('ArrowDown')
    await expect(pageTitle(page)).not.toBeFocused()
  })

  test('Enter in the title of a page whose blocks are gone makes one', async ({ page }) => {
    const garden = await seedPage(page, TITLE, [[0, 'roses']])
    await openPageByTitle(page, TITLE)
    await deleteBlockViaContextMenu(page, page.getByTestId('sortable-block'))
    // The blank line an empty page gets can be there already, or still be on its way.
    await expect(main(page).getByText('roses')).toHaveCount(0)
    await pageTitle(page).click()
    await page.keyboard.press('Enter')
    await write(page, 'herbs')
    await page.keyboard.press('Escape')
    await expect.poll(() => backendTexts(page, garden.pageId)).toEqual(['herbs'])
  })

  test('Space scrolls a page opened by name, and Enter writes where that leads', async ({
    page,
  }) => {
    const rows = Array.from({ length: 60 }, (_, i) => [0, `line ${i}`] as const)
    const garden = await seedPage(page, TITLE, rows)
    await openPageByTitle(page, TITLE)
    await expect(page.getByTestId('block-static').first()).toBeVisible()
    await expect(main(page)).toBeFocused()
    await page.keyboard.press('Space')
    await expect.poll(() => main(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(300)
    await expect(
      page.locator(`[contenteditable="true"]:not([aria-label="Page title"])`),
    ).toHaveCount(0)

    await page.keyboard.press('Enter')
    await page.keyboard.type('here ')
    await expect(page.getByTestId('block-editor')).toContainText('here ')
    await page.keyboard.press('Escape')
    const written = async () =>
      (await backendTexts(page, garden.pageId)).findIndex((text) => text.startsWith('here '))
    await expect.poll(written).toBeGreaterThan(5)
  })

  test('Enter down at the references writes nothing', async ({ page }) => {
    const garden = await seedPage(page, TITLE, [
      [0, 'roses'],
      [0, 'herbs'],
    ])
    const rows = Array.from({ length: 30 }, (_, i) => [0, `[[${garden.pageId}]] ${i}`] as const)
    await seedPage(page, 'Shed', rows)
    await openPageByTitle(page, TITLE)
    const roses = page.getByTestId('block-static').first()
    await expect(roses).toBeVisible()
    await expect(async () => {
      await main(page).evaluate((el) => el.scrollTo(0, el.scrollHeight))
      await expect(page.getByTestId('sortable-block').last()).not.toBeInViewport({ timeout: 500 })
    }).toPass()
    await page.keyboard.press('Enter')
    await page.keyboard.type('red')
    await expect(page.getByTestId('block-editor')).toHaveCount(0)
    expect(await backendTexts(page, garden.pageId)).toEqual(['roses', 'herbs'])
  })

  test('Up goes to the end of a title with a link in it', async ({ page }) => {
    const herbs = await seedPage(page, 'Herbs', [[0, 'mint']])
    const garden = await seedPage(page, TITLE, [[0, 'roses']])
    await openPageByTitle(page, TITLE)
    const linked = `${TITLE} [[${herbs.pageId}]]`
    await pageTitle(page).fill(linked)
    await page.keyboard.press('Tab')
    await expect(pageTitle(page)).not.toHaveAttribute('contenteditable')
    await page.getByTestId('block-static').first().click()
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowUp')
    await expect(pageTitle(page)).toHaveAttribute('contenteditable', 'true')
    await expect(pageTitle(page)).toBeFocused()
    await page.keyboard.type(' plan')
    await page.keyboard.press('Enter')
    await expect.poll(() => storedTitle(page, garden)).toBe(`${linked} plan`)
  })

  test('Down stays in the title of a page edited as Markdown', async ({ page }) => {
    await seedPage(page, TITLE, [[0, 'roses']])
    await openPageByTitle(page, TITLE)
    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Edit as Markdown' }).click()
    await expect(page.getByRole('menu')).toHaveCount(0)
    await pageTitle(page).click()
    await page.keyboard.press('ArrowDown')
    await expect(pageTitle(page)).toBeFocused()
  })

  test('a page whose tab is clicked scrolls with Space', async ({ page }) => {
    const rows = Array.from({ length: 60 }, (_, i) => [0, `line ${i}`] as const)
    await seedPage(page, TITLE, rows)
    await seedPage(page, 'Shed', [[0, 'spade']])
    await openPageByTitle(page, TITLE)
    await page.locator('[data-slot="sidebar"]').getByRole('button', { name: 'Pages' }).click()
    await page.locator('.page-browser-item', { hasText: 'Shed' }).click({ button: 'middle' })
    await page.getByRole('tab', { name: TITLE }).click()
    await expect(page.getByTestId('block-static').first()).toHaveText('line 0')
    await expect(main(page)).toBeFocused()
    await page.keyboard.press('Space')
    await expect.poll(() => main(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(300)
  })
})
