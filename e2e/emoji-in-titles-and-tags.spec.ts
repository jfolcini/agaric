/**
 * Regression guard: emoji must work in page titles and tag names.
 *
 * We deliberately did NOT build dedicated page/tag emoji-icon fields
 * (parked: #283, #284) on the basis that a user can already put an emoji
 * directly in the page *title* text and in a *tag name*. These tests lock
 * that justification in — emoji are plain Unicode, so the title
 * contentEditable and the tag-create path must carry them intact. Each test
 * reads the stored title or tag name back from the backend.
 */
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeDialog,
  activeMenu,
  expect,
  focusBlock,
  ipc,
  openPage,
  pageTitle,
  test,
  waitForBoot,
} from './helpers'

const PARTY = '\u{1F389}' // 🎉
const ROCKET = '\u{1F680}' // 🚀

test.describe('Emoji in titles & tags (#130) @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
  })

  test('a page title accepts and keeps an emoji', async ({ page }) => {
    const title = page.locator('[aria-label="Page title"]')
    await title.click()
    // Append an emoji to the existing title (avoids renaming the page away
    // from the title other tests/navigation rely on).
    await page.keyboard.press('End')
    await page.keyboard.type(` ${PARTY}`)
    // Blur to the editor body so the title commits.
    await focusBlock(page)

    await expect(title).toContainText(PARTY)
    await expect(title).toContainText('Getting Started')
    await expect
      .poll(
        async () =>
          (
            await ipc<{ content: string }>(page, 'get_block', {
              blockId: SEED_IDS.PAGE_GETTING_STARTED,
            })
          ).content,
      )
      .toBe(`Getting Started ${PARTY}`)
  })

  test('typing goes on in the title behind an emoji picked for it', async ({ page }) => {
    const title = pageTitle(page)
    const kebab = page.getByRole('button', { name: 'Page actions', exact: true })
    const openPicker = async () => {
      await kebab.click()
      await activeMenu(page).getByRole('menuitem', { name: 'Insert emoji', exact: true }).click()
      await expect(page.getByRole('searchbox', { name: 'Search emoji', exact: true })).toBeFocused()
    }
    await title.click()
    await page.keyboard.press('End')

    // Dismissed without a pick, the picker gives the focus back to the menu's button.
    await openPicker()
    await page.keyboard.press('Escape')
    await expect(kebab).toBeFocused()

    await openPicker()
    await page.getByRole('searchbox', { name: 'Search emoji', exact: true }).fill('rocket')
    await activeDialog(page).getByRole('gridcell', { name: 'rocket', exact: true }).click()
    await expect(title).toBeFocused()
    await page.keyboard.type(' trip')
    await page.keyboard.press('Enter')

    await expect(title).toHaveText(`Getting Started${ROCKET} trip`)
    await expect
      .poll(
        async () =>
          (
            await ipc<{ content: string }>(page, 'get_block', {
              blockId: SEED_IDS.PAGE_GETTING_STARTED,
            })
          ).content,
      )
      .toBe(`Getting Started${ROCKET} trip`)
  })

  test('a tag can be created with an emoji in its name', async ({ page }) => {
    const editor = await focusBlock(page)
    await page.keyboard.press('Control+a')
    await editor.pressSequentially(`ship it @${ROCKET}rocket`, { delay: 30 })

    const list = page.locator('[data-testid="suggestion-list"]')
    await expect(list).toBeVisible({ timeout: 5000 })
    const createItem = list.locator('[data-testid="suggestion-item"]', { hasText: /[Cc]reate/ })
    await expect(createItem).toBeVisible({ timeout: 5000 })
    await createItem.click()

    const chip = editor.locator('[data-testid="tag-ref-chip"]')
    await expect(chip).toBeVisible({ timeout: 5000 })
    await expect(chip).toContainText(ROCKET)
    await expect
      .poll(async () => {
        const tags = await ipc<Array<{ name: string }>>(page, 'list_all_tags_in_space', {
          scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
        })
        return tags.map((tag) => tag.name)
      })
      .toContain(`${ROCKET}rocket`)
  })
})
