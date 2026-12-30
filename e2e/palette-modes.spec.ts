/**
 * The palette's rows beyond a page hit: the `#` tag rows, a block hit, the "+N more" pill, a
 * result opened behind with Ctrl+Enter, each row's Tab action menu, the Recent pages rows and
 * their bookmark toggle, and the recent commands Ctrl+. runs again without the palette.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { pageRow } from './domain'
import {
  expect,
  expectViewLoaded,
  ipc,
  navigateToView,
  openPage,
  pageTitle,
  readClipboard,
  test,
  waitForBoot,
} from './helpers'
import { modeSwitch, openPageByTitle, PAGE_EDITOR } from './page-mode'

const QUICK_NOTES = SEED_IDS.PAGE_QUICK_NOTES

function paletteInput(page: Page): Locator {
  return page.getByTestId('command-palette-input')
}

/** Open the palette from the sidebar's Pages button, out of any editor, and type `query`. */
async function openPalette(page: Page, query = ''): Promise<Locator> {
  await navigateToView(page, 'Pages')
  await expectViewLoaded(page, 'Pages')
  await page.keyboard.press('Control+k')
  const input = paletteInput(page)
  await expect(input).toBeFocused()
  if (query !== '') await input.fill(query)
  return input
}

/** Tab on the highlighted `row` opens its action menu; returns the menu. */
async function openActionMenu(page: Page, row: Locator): Promise<Locator> {
  await row.hover()
  await expect(row).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Tab')
  const menu = page.getByTestId('palette-action-menu')
  await expect(menu).toBeVisible()
  return menu
}

function editorTabs(page: Page): Locator {
  return page.getByRole('tablist', { name: 'Editor tabs' }).getByRole('tab')
}

function sidebarBookmarks(page: Page): Locator {
  return page.getByTestId('sidebar-bookmarks').locator('[data-sidebar="menu-button"]')
}

test.describe('palette rows and modes @search @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a command’s name that no page has runs the command, above Create page', async ({
    page,
  }) => {
    await openPalette(page, 'trash')
    const createPage = page.getByTestId('palette-create-page')
    await expect(createPage).toBeVisible()
    await expect(page.getByTestId('palette-cmd-go-trash')).toHaveAttribute('aria-selected', 'true')
    await expect(createPage).toHaveAttribute('aria-selected', 'false')
    await page.keyboard.press('Enter')
    await expectViewLoaded(page, 'Trash')
  })

  test('a # tag row opens Search on that tag', async ({ page }) => {
    await openPalette(page, '#wor')
    await page.getByTestId(`palette-tag-${SEED_IDS.TAG_WORK}`).click()

    await expectViewLoaded(page, 'Search')
    await expect(page.getByRole('combobox', { name: 'Search blocks' })).toHaveValue('tag:#work')
    // What a tag search finds is the bridge's to show (`search-filters.spec.ts`).
    await expect(page.getByTestId('filter-chip-bar')).toContainText('tag:#work')
  })

  test('a block hit opens its page with that block being edited', async ({ page }) => {
    await openPalette(page, 'search panel')
    await page.getByTestId(`palette-block-${SEED_IDS.BLOCK_GS_5}`).click()

    await expect(paletteInput(page)).toBeHidden()
    await expect(pageTitle(page)).toHaveText('Getting Started')
    await expect(
      page.locator(
        `[data-testid="sortable-block"][data-block-id="${SEED_IDS.BLOCK_GS_5}"] [contenteditable="true"]`,
      ),
    ).toBeFocused()
  })

  test('"+N more" opens Search on the query', async ({ page }) => {
    for (const word of ['one', 'two', 'three', 'four']) {
      await ipc(page, 'create_block', {
        blockType: 'content',
        content: `zebracrossing ${word}`,
        parentId: SEED_IDS.PAGE_PROJECTS,
        index: null,
        scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
        blockId: null,
      })
    }
    await openPalette(page, 'zebracrossing')
    const more = page.getByTestId(`palette-more-pill-${SEED_IDS.PAGE_PROJECTS}`)
    await expect(more).toHaveText('+2 more in this page')
    await more.click()

    await expectViewLoaded(page, 'Search')
    await expect(page.getByRole('combobox', { name: 'Search blocks' })).toHaveValue('zebracrossing')
    await expect(page.locator('[data-testid^="search-result-row-"]')).toHaveCount(4)
  })

  test('Ctrl+Enter and "Open in new tab" open a hit behind, the view staying', async ({ page }) => {
    await openPalette(page, 'search panel')
    const header = page.getByTestId(`palette-page-header-${SEED_IDS.PAGE_GETTING_STARTED}`)
    await header.hover()
    await expect(header).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Control+Enter')

    await expect(paletteInput(page)).toBeHidden()
    await expect(editorTabs(page)).toHaveCount(2)
    await expect(editorTabs(page).nth(1)).toHaveText('Getting Started')
    await expect(editorTabs(page).nth(0)).toHaveAttribute('aria-selected', 'true')
    await expectViewLoaded(page, 'Pages')

    await page.keyboard.press('Control+k')
    await paletteInput(page).fill('complement')
    const menu = await openActionMenu(page, page.getByTestId(`palette-page-header-${QUICK_NOTES}`))
    await menu.getByRole('menuitem', { name: /^Open in new tab/ }).click()

    await expect(editorTabs(page)).toHaveCount(3)
    await expect(editorTabs(page).nth(2)).toHaveText('Quick Notes')
    await expect(editorTabs(page).nth(0)).toHaveAttribute('aria-selected', 'true')
    await expectViewLoaded(page, 'Pages')
  })

  // In page mode, whose editor stays mounted behind the palette.
  test('in [[ mode the row menu opens the page and Enter inserts its link', async ({ page }) => {
    await openPageByTitle(page, 'Quick Notes')
    await modeSwitch(page, 'Page').click()
    const block = page.locator(`${PAGE_EDITOR} [data-page-block]`).first()
    const target = page.getByTestId(`palette-page-header-${SEED_IDS.PAGE_GETTING_STARTED}`)
    async function searchLink(): Promise<void> {
      // At its start: the middle of the line can be its page link.
      await block.click({ position: { x: 4, y: 8 } })
      await page.keyboard.press('Control+o')
      await paletteInput(page).fill('[[getting')
      await expect(target).toHaveAttribute('aria-selected', 'true')
    }

    await searchLink()
    const menu = await openActionMenu(page, target)
    await menu.getByRole('menuitem', { name: 'Open in new tab', exact: true }).click()
    await expect(paletteInput(page)).toBeHidden()
    await expect(editorTabs(page)).toHaveText(['Quick Notes', 'Getting Started'])
    await expect(block).not.toContainText('[[Getting Started]]')

    await searchLink()
    await page.keyboard.press('Enter')
    await expect(paletteInput(page)).toBeHidden()
    await expect(block).toContainText('[[Getting Started]]')

    await searchLink()
    await (
      await openActionMenu(page, target)
    )
      .getByRole('menuitem', { name: 'Open', exact: true })
      .click()
    await expect(pageTitle(page)).toHaveText('Getting Started')
  })

  test("a block hit's menu copies its block link and opens its page", async ({ page }) => {
    const block = `palette-block-${SEED_IDS.BLOCK_GS_5}`
    await openPalette(page, 'search panel')
    await page.getByTestId(block).click({ button: 'right' })
    let menu = page.getByTestId('palette-action-menu')
    // It stands at its row, under it or above it.
    await expect
      .poll(async () => {
        const [row, box] = [await page.getByTestId(block).boundingBox(), await menu.boundingBox()]
        if (row === null || box === null) return 'missing'
        const gap = box.y > row.y ? box.y - row.y - row.height : row.y - box.y - box.height
        return { left: Math.round(box.x - row.x), gap: Math.round(gap) }
      })
      .toEqual({ left: 0, gap: 4 })
    await menu.getByRole('menuitem', { name: 'Copy block link' }).click()
    await expect.poll(() => readClipboard(page)).toBe(`((${SEED_IDS.BLOCK_GS_5}))`)
    await expect(page.getByText('Block link copied to clipboard')).toBeVisible()
    // The palette stays open, its input holding the keys again: Tab reopens the menu.
    await expect(paletteInput(page)).toBeFocused()

    menu = await openActionMenu(page, page.getByTestId(block))
    await menu.getByRole('menuitem', { name: /^Open page/ }).click()
    await expect(paletteInput(page)).toBeHidden()
    await expect(pageTitle(page)).toHaveText('Getting Started')
  })

  test('a recent page row opens it; its menu copies its link, reveals it, removes it', async ({
    page,
  }) => {
    const recent = page.getByTestId(`palette-recent-${QUICK_NOTES}`)
    await openPage(page, 'Quick Notes')

    await openPalette(page)
    let menu = await openActionMenu(page, recent)
    await menu.getByRole('menuitem', { name: 'Copy page link' }).click()
    await expect.poll(() => readClipboard(page)).toBe(`[[${QUICK_NOTES}]]`)

    menu = await openActionMenu(page, recent)
    await menu.getByRole('menuitem', { name: 'Reveal in Pages view' }).click()
    await expect(paletteInput(page)).toBeHidden()
    await expectViewLoaded(page, 'Pages')
    await expect(page.getByPlaceholder('Search pages...')).toHaveValue('Quick Notes')
    await expect(page.getByRole('grid').locator('[data-page-item]')).toHaveCount(1)
    await expect(pageRow(page, 'Quick Notes').locator('mark')).toHaveText('Quick Notes')

    await openPalette(page)
    await recent.click()
    await expect(paletteInput(page)).toBeHidden()
    await expect(pageTitle(page)).toHaveText('Quick Notes')

    await openPalette(page)
    menu = await openActionMenu(page, recent)
    await menu.getByRole('menuitem', { name: 'Remove from recents' }).click()
    await expect(recent).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(paletteInput(page)).toBeHidden()
    await page.keyboard.press('Control+k')
    await expect(paletteInput(page)).toBeFocused()
    await expect(page.getByTestId('palette-commands-navigate')).toBeVisible()
    await expect(recent).toHaveCount(0)
  })

  test('a recent page is bookmarked from its menu and its toggle, as the sidebar shows', async ({
    page,
  }) => {
    const recent = page.getByTestId(`palette-recent-${QUICK_NOTES}`)
    await openPage(page, 'Quick Notes')
    await expect(sidebarBookmarks(page)).toHaveCount(0)

    await openPalette(page)
    let menu = await openActionMenu(page, recent)
    await menu.getByRole('menuitem', { name: 'Bookmark', exact: true }).click()
    await expect(sidebarBookmarks(page)).toHaveText(['Quick Notes'])

    // Re-read: away and back, the palette offers to remove the bookmark.
    await page.keyboard.press('Escape')
    await navigateToView(page, 'Tags')
    await expectViewLoaded(page, 'Tags')
    await openPalette(page)
    await expect(recent).toHaveAttribute('data-bookmarked', 'true')
    menu = await openActionMenu(page, recent)
    await menu.getByRole('menuitem', { name: 'Remove bookmark' }).click()
    await expect(sidebarBookmarks(page)).toHaveCount(0)

    // The row's own toggle, named for what it does next.
    const toggle = page.getByTestId(`palette-recent-bookmark-${QUICK_NOTES}`)
    await expect(toggle).toHaveAccessibleName('Bookmark Quick Notes')
    await toggle.click()
    await expect(sidebarBookmarks(page)).toHaveText(['Quick Notes'])
    await expect(toggle).toHaveAccessibleName('Remove Quick Notes from bookmarks')
    await toggle.click()
    await expect(sidebarBookmarks(page)).toHaveCount(0)
  })

  test('a run command shows under Recent, and Ctrl+. runs it again without the palette', async ({
    page,
  }) => {
    await page.keyboard.press('Control+p')
    await paletteInput(page).fill('Open Trash')
    await page.getByTestId('palette-cmd-go-trash').click()
    await expectViewLoaded(page, 'Trash')

    await navigateToView(page, 'Settings')
    await expectViewLoaded(page, 'Settings')
    await page.keyboard.press('Control+p')
    await page
      .getByTestId('palette-commands-recent')
      .getByTestId('palette-cmd-recent-go-trash')
      .click()
    await expectViewLoaded(page, 'Trash')

    await navigateToView(page, 'Graph')
    await expectViewLoaded(page, 'Graph')
    await page.keyboard.press('Control+Period')
    await expectViewLoaded(page, 'Trash')
    await expect(paletteInput(page)).toHaveCount(0)
  })
})
