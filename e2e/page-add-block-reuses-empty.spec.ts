import { devices, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  afterFrame,
  createPageFromPagesView,
  expect,
  focusBlock,
  ipc,
  navigateToView,
  openPage,
  openPageInNewTab,
  openPageMobile,
  pageTitle,
  reopenPage,
  test,
  waitForBoot,
} from './helpers'

/**
 * "Add block" on a page whose last block is already empty focuses that block
 * instead of minting a second one.
 *
 * A fresh page is seeded with one empty block (BlockTree's
 * `autoCreateFirstBlock`). Once the caret has left it, the blur cleanup keeps
 * it, because it is the page's only block; a second empty block from "Add
 * block" then stranded it above the one the user types into, and no later
 * focus change ever revisits it.
 */
test('Add block focuses the empty seed block of a fresh page @editor @pages', async ({ page }) => {
  await waitForBoot(page)
  await navigateToView(page, 'Pages')
  await createPageFromPagesView(page, 'Seeded Page')

  const rows = page.locator('[data-testid="sortable-block"]')
  const editor = page.locator('[data-testid="block-editor"]')
  await expect(rows).toHaveCount(1)
  await expect(editor).toBeVisible()
  const seedId = await editor.getAttribute('data-block-id')
  expect(seedId).not.toBeNull()

  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)

  await page.getByRole('button', { name: 'Add block', exact: true }).click()
  await expect(editor).toHaveAttribute('data-block-id', seedId as string)
  await expect(rows).toHaveCount(1)
})

/** Click, or tap, the empty part of the view, right of and above its bottom left corner by `x` and 100 px, clear of a phone’s bottom bar. */
async function pressBelow(page: Page, x = 200, how: 'click' | 'tap' = 'click'): Promise<void> {
  const main = await page.locator('#main-content').boundingBox()
  if (!main) throw new Error('the view has no box')
  const at = [main.x + x, main.y + main.height - 100] as const
  await (how === 'tap' ? page.touchscreen.tap(...at) : page.mouse.click(...at))
}

/** Once the last row has the caret: a new row shows before it, and keys typed in between go nowhere. */
const caretInLastRow = (page: Page) =>
  expect(
    page.locator('[data-testid="sortable-block"]').last().locator('[contenteditable="true"]'),
  ).toBeFocused()

// Wide enough, the page has its notes and its tasks in two columns.
for (const width of [1280, 1900]) {
  test(`a click on the empty part below a page starts a line, ${width} px wide @editor @pages`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1400 })
    await waitForBoot(page)
    await openPage(page, 'Quick Notes')
    const rows = page.locator('[data-testid="sortable-block"]')
    await expect(rows.first()).toBeVisible()
    const before = await rows.count()

    await pressBelow(page)

    await expect(rows).toHaveCount(before + 1)
    await caretInLastRow(page)
    await page.keyboard.type('from below')
    await page.keyboard.press('Escape')
    await reopenPage(page, 'Quick Notes')
    await expect(page.getByTestId('block-static').last()).toHaveText('from below')
  })
}

test('a click below that closes the block menu or the slash list starts no line @editor @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, 'Quick Notes')
  const rows = page.locator('[data-testid="sortable-block"]')
  await expect(rows).toHaveCount(2)

  const menu = page.getByRole('menu')
  await page.getByTestId('block-static').first().click({ button: 'right' })
  await expect(menu).toBeVisible()
  await afterFrame(page)
  await pressBelow(page)
  await expect(menu).toHaveCount(0)
  await expect(page.getByTestId('block-editor')).toHaveCount(0)
  await expect(rows).toHaveCount(2)

  await focusBlock(page, 1)
  await page.keyboard.press('End')
  await page.keyboard.type(' /tem')
  await expect(page.getByTestId('suggestion-popup')).toBeVisible()
  await afterFrame(page)
  await pressBelow(page)
  await expect(page.getByTestId('suggestion-popup')).toHaveCount(0)
  await expect(page.getByTestId('block-editor')).toHaveCount(0)
  await expect(rows).toHaveCount(2)
})

test('a click on the empty part below a page in page mode starts a line @editor @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, 'Quick Notes')
  await page.getByRole('radio', { name: 'Page', exact: true }).click()
  const blocks = page.locator('[data-testid="page-mode-editor"] [data-page-block]')
  await expect(blocks.first()).toBeVisible()
  const before = await blocks.count()

  await pressBelow(page)

  await expect(blocks).toHaveCount(before + 1)
  await expect(page.getByTestId('page-mode-editor')).toBeFocused()
  await page.keyboard.type('from below')
  await expect(blocks.last()).toHaveText('from below')
})

test.describe('on a phone @editor @pages @mobile', () => {
  const { defaultBrowserType: _, ...phone } = devices['Pixel 7']
  test.use(phone)

  test('a tap below a page starts a line, also out of a line being edited', async ({ page }) => {
    await waitForBoot(page)
    await openPageMobile(page, 'Quick Notes')
    const rows = page.locator('[data-testid="sortable-block"]')
    const editor = page.locator('[data-testid="block-editor"]')
    const before = await rows.count()

    await pressBelow(page, 200, 'tap')
    await expect(rows).toHaveCount(before + 1)
    await caretInLastRow(page)
    await page.keyboard.type('one')
    await pressBelow(page, 200, 'tap')
    await expect(rows).toHaveCount(before + 2)
    await caretInLastRow(page)
    await page.keyboard.type('two')
    await expect(editor).toHaveText('two')
    await expect(page.getByTestId('block-static').last()).toHaveText('one')
  })
})

test.describe('the first block of an empty page and the title @editor @pages', () => {
  /** An empty page `title`, and every later `create_block` answered `ms` late. */
  async function emptyPage(page: Page, title: string, ms: number): Promise<void> {
    await ipc(page, 'create_page_in_space', {
      parentId: null,
      content: title,
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    await page.evaluate((late) => {
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__
      const { invoke } = internals
      internals.invoke = async (cmd, ...rest) => {
        const answer = await invoke(cmd, ...rest)
        if (cmd === 'create_block') await new Promise((resolve) => setTimeout(resolve, late))
        return answer
      }
    }, ms)
  }

  test('a title clicked into before the block is there keeps the caret', async ({ page }) => {
    await waitForBoot(page)
    await emptyPage(page, 'Bare', 1500)
    await openPage(page, 'Bare')
    await pageTitle(page).click()
    await expect(page.getByTestId('sortable-block')).toHaveCount(0)
    await expect(page.getByTestId('sortable-block')).toHaveCount(1)
    await page.keyboard.press('End')
    await page.keyboard.type('ly')
    await expect(pageTitle(page)).toHaveText('Barely')
  })

  test('a page opened with the caret in the title of another gives it to the block', async ({
    page,
  }) => {
    await waitForBoot(page)
    await emptyPage(page, 'Bare', 0)
    await openPage(page, 'Quick Notes')
    await pageTitle(page).click()
    await expect(pageTitle(page)).toBeFocused()
    await openPageInNewTab(page, 'Bare')
    await expect(
      page.locator('[data-testid="block-editor"] [contenteditable="true"]'),
    ).toBeFocused()
  })
})
