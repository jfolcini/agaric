import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  activeSuggestionList,
  expect,
  focusBlock,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  pageTitle,
  pickWithEnter,
  saveBlock,
  seedSearchBlocks,
  test,
  touchLongPress,
  waitForBoot,
} from './helpers'

/**
 * A middle click on something that opens a page, or "Open in new tab" in its
 * right-click menu, opens the page in a background tab: the tab strip gains
 * it and the current view stays on screen. A Ctrl/Cmd+click on a link or a
 * query's result does the same, and Alt+Enter at a link follows it, in block mode and page mode. A
 * `((ref))` opened behind lands on its block once its tab is brought forward.
 *
 * Seed data (tauri-mock): "Getting Started" holds a [[Quick Notes]] link, and
 * "Quick Notes"' first block says "These notes complement…".
 */

/** The seeded Getting Started block holding the [[Quick Notes]] link. */
const LINK_BLOCK = SEED_IDS.BLOCK_GS_2
/** The seeded first block of Quick Notes, "These notes complement…". */
const QUICK_NOTES_FIRST_BLOCK = SEED_IDS.BLOCK_QN_1
const PAGE_MODE_EDITOR = '[data-testid="page-mode-editor"]'

function tabs(page: Page): Locator {
  return page.getByRole('tablist', { name: 'Editor tabs' }).getByRole('tab')
}

async function openPagesView(page: Page) {
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Pages', exact: true })
    .click()
  const row = page.locator('.page-browser-item', { hasText: 'Quick Notes' })
  await expect(row).toBeVisible()
  return row
}

async function expectStillOnPagesWithBackgroundTab(page: Page) {
  // No page was open before it, so it is the only tab.
  await expect(tabs(page)).toHaveText(/Quick Notes/)
  await expect(tabs(page)).toHaveAttribute('aria-selected', 'false')
  await expect(page.locator('[aria-label="Page title"]')).toHaveCount(0)
  await expect(page.locator('.page-browser-item').first()).toBeVisible()
}

async function expectStillOnGettingStartedWithBackgroundTab(page: Page) {
  await expect(tabs(page)).toHaveCount(2)
  await expect(tabs(page).nth(0)).toHaveText(/Getting Started/)
  await expect(tabs(page).nth(0)).toHaveAttribute('aria-selected', 'true')
  await expect(tabs(page).nth(1)).toHaveText(/Quick Notes/)
  await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'false')
  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Getting Started')
}

async function openInPageMode(page: Page) {
  await openPage(page, 'Getting Started')
  await page
    .getByRole('radiogroup', { name: 'Editing mode' })
    .getByRole('radio', { name: 'Page' })
    .click()
  await expect(page.locator(`${PAGE_MODE_EDITOR} [data-testid="block-link-chip"]`)).toBeVisible()
}

function inlineLink(page: Page): Locator {
  return page
    .getByTestId('block-tree')
    .locator('[data-testid="block-link-chip"]', { hasText: 'Quick Notes' })
}

/** "Getting Started" with a table-mode query block; returns its first page name. */
async function queryTablePageName(page: Page): Promise<Locator> {
  await openPage(page, 'Getting Started')
  await focusBlock(page)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('{{query tag:work table:true}}', { delay: 20 })
  await saveBlock(page)
  const pageName = page.locator('[data-testid="query-result"] table').getByRole('link').first()
  await expect(pageName).toBeVisible()
  // The last of the columns that come after the rows and move the page names aside.
  await expect(page.getByRole('columnheader', { name: 'Project' })).toBeVisible()
  return pageName
}

async function expectOnlyOpenInNewTabMenu(page: Page) {
  await expect(page.getByRole('menuitem', { name: 'Open in new tab' })).toBeVisible()
  // Counted by attribute: the open menu hides a second one from the accessibility tree.
  await expect(page.locator('[role="menu"]')).toHaveCount(1)
}

test.describe('Background tabs @pages @mobile @search', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('middle click on an inline link opens it behind the current page', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await expect(tabs(page)).toHaveCount(0)

    await inlineLink(page).click({ button: 'middle' })

    await expectStillOnGettingStartedWithBackgroundTab(page)
    // The static block was not turned into the editor.
    await expect(page.locator('[data-testid="block-editor"] [contenteditable="true"]')).toHaveCount(
      0,
    )
  })

  test('middle click on a Pages row opens it behind the Pages view', async ({ page }) => {
    const row = await openPagesView(page)

    await row.click({ button: 'middle' })

    await expectStillOnPagesWithBackgroundTab(page)

    // The page opened next has a tab of its own, in front.
    await page.locator('.page-browser-item', { hasText: 'Getting Started' }).click()
    await expectStillOnGettingStartedWithBackgroundTab(page)
  })

  test('Ctrl+click on a bookmark opens it behind, and Shift+click in the side pane', async ({
    page,
  }) => {
    await openPage(page, 'Quick Notes')
    await page.getByRole('button', { name: 'Bookmark this page' }).click()
    await openPage(page, 'Getting Started')
    const bookmark = page
      .getByTestId('sidebar-bookmarks')
      .getByRole('button', { name: 'Quick Notes', exact: true })

    await bookmark.click({ modifiers: ['Shift'] })
    await expect(page.locator('[data-slot="side-pane"]')).toContainText('These notes complement')
    await expect(tabs(page)).toHaveCount(0)
    await bookmark.click({ modifiers: ['ControlOrMeta'] })
    await expectStillOnGettingStartedWithBackgroundTab(page)
  })

  test('Shift+click on a recent page opens it in the side pane', async ({ page }) => {
    await openPage(page, 'Quick Notes')
    await openPage(page, 'Getting Started')
    await page
      .getByTestId('quick-access-bar')
      .getByRole('button', { name: 'Quick Notes' })
      .click({ modifiers: ['Shift'] })
    await expect(page.locator('[data-slot="side-pane"]')).toContainText('These notes complement')
    await expect(pageTitle(page)).toHaveText('Getting Started')
  })

  test('a page’s tag under its title opens: here, or in a tab behind', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Add tag', exact: true }).click()
    await activePopover(page).getByRole('button', { name: 'work', exact: true }).click()
    await page.keyboard.press('Escape')
    const chip = page
      .getByRole('group', { name: 'work', exact: true })
      .getByRole('button', { name: 'work', exact: true })

    await chip.click({ modifiers: ['ControlOrMeta'] })
    await expect(tabs(page)).toHaveText([/Getting Started/, /work/])
    await chip.click({ button: 'middle' })
    await expect(tabs(page)).toHaveText([/Getting Started/, /work/, /work/])
    await expect(pageTitle(page)).toHaveText('Getting Started')
    await chip.click()
    await expect(pageTitle(page)).toHaveText('work')
  })

  test('right click → "Open in new tab" on an inline link opens it behind the page', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')

    await inlineLink(page).click({ button: 'right' })
    const item = page.getByRole('menuitem', { name: 'Open in new tab' })
    await expect(item).toBeVisible()
    await item.click()

    await expectStillOnGettingStartedWithBackgroundTab(page)
  })

  test('right click → "Open in new tab" on a Pages row opens it behind the Pages view', async ({
    page,
  }) => {
    const row = await openPagesView(page)

    await row.click({ button: 'right' })
    const item = page.getByRole('menuitem', { name: 'Open in new tab' })
    await expect(item).toBeVisible()
    await item.click()

    await expectStillOnPagesWithBackgroundTab(page)
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(row).toBeFocused()
  })

  test('right click on a page name in a query table opens its menu and not the block menu', async ({
    page,
  }) => {
    await (await queryTablePageName(page)).click({ button: 'right' })

    await expectOnlyOpenInNewTabMenu(page)
  })
})

test.describe('Query results @search @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await seedSearchBlocks(page, [{ content: 'Behind spec', todo: 'TODO' }])
    await navigateToView(page, 'Advanced query')
    await page.getByRole('searchbox').fill('behind spec')
  })

  const RESULTS = {
    List: (page: Page) => page.getByTestId('query-result-item'),
    Table: (page: Page) =>
      page.getByRole('row').getByRole('button', { name: 'Behind spec', exact: true }),
    Board: (page: Page) => page.getByTestId('query-board-card'),
  }
  for (const [view, resultIn] of Object.entries(RESULTS)) {
    test(`a result in the ${view} opens behind it, and in the side pane`, async ({ page }) => {
      await page.getByRole('radio', { name: view, exact: true }).click()
      const result = resultIn(page)
      await expect(result).toHaveCount(1)
      const behind = tabs(page).filter({ hasText: 'Projects' })

      await result.click({ button: 'middle' })
      await expect(behind).toHaveCount(1)
      await result.click({ modifiers: ['ControlOrMeta'] })
      await expect(behind).toHaveCount(2)
      await result.click({ modifiers: ['Shift'] })
      await expect(
        page.getByRole('complementary', { name: 'Side pane: Projects', exact: true }),
      ).toBeVisible()
      await expect(result).toBeVisible()
      await expect(behind).toHaveCount(2)
    })
  }

  test('right click on a task has the Agenda’s menu, whose calendar sets its date', async ({
    page,
  }) => {
    const row = page.getByTestId('query-result-item')
    await expect(row).toHaveCount(1)
    await row.click({ button: 'right' })
    await expect(page.getByRole('menuitem')).toHaveText([
      /^Due today/,
      /^Tomorrow/,
      /^Next week/,
      'Pick a date…',
      'Set priority P1',
      'Cancel task',
      'Open in new tab',
    ])
    await page.getByRole('menuitem', { name: 'Pick a date…' }).click()
    const calendar = page.getByRole('dialog', { name: 'Reschedule' })
    await expect(calendar).toBeVisible()
    await calendar.getByRole('button', { name: /Tomorrow/ }).click()
    await expect(calendar).toHaveCount(0)
    await expect(row.getByRole('button', { name: /^Tomorrow, Due/ })).toBeVisible()
    await expect(row).toBeFocused()
  })
})

test.describe('A page title being edited @pages @editor', () => {
  test('Ctrl+Tab to another page saves it, to the page it was typed for', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await inlineLink(page).click({ button: 'middle' })
    await expect(tabs(page)).toHaveCount(2)
    const title = page.getByRole('textbox', { name: 'Page title' })
    await title.click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('Renamed page')

    await page.keyboard.press('Control+Tab')

    await expect(title).toHaveText('Quick Notes')
    await page.keyboard.press('Control+Tab')
    await expect(title).toHaveText('Renamed page')
    const titles = [SEED_IDS.PAGE_GETTING_STARTED, SEED_IDS.PAGE_QUICK_NOTES].map(
      async (blockId) => (await ipc<{ content: string }>(page, 'get_block', { blockId })).content,
    )
    expect(await Promise.all(titles)).toEqual(['Renamed page', 'Quick Notes'])
  })
})

test.describe('Background tabs on a touch tablet @pages @mobile', () => {
  const tablet = devices['iPad Pro 11 landscape']
  test.use({ viewport: tablet.viewport, hasTouch: true, isMobile: tablet.isMobile })

  test('a long-press on a page name in a query table opens its menu and not the block menu', async ({
    page,
  }) => {
    await waitForBoot(page)
    // The table scrolls sideways, and its Page column can start out of view.
    await (await queryTablePageName(page)).scrollIntoViewIfNeeded()

    // Past the menu's own long-press: CDP touch fires no native `contextmenu`.
    await touchLongPress(page, '[data-testid="query-result"] table [role="link"]', 900)

    await expectOnlyOpenInNewTabMenu(page)
  })

  test('a bookmark and a tab open their menus as a hold is let go', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await page.getByRole('button', { name: 'Bookmark this page' }).click()

    await touchLongPress(page, '[data-testid="sidebar-bookmarks"] [data-sidebar="menu-button"]')
    await page.getByRole('menuitem', { name: 'Open in new tab' }).tap()

    await touchLongPress(page, '[role="tab"][aria-selected="true"]')
    await page.getByRole('menuitem', { name: 'Close other tabs' }).tap()
    await expect(page.getByRole('tablist', { name: 'Editor tabs' })).toHaveCount(0)
  })
})

test.describe('Ctrl+click opens a link in a background tab, and Alt+Enter follows it @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('Ctrl+click on a link in a block opens it behind the current page', async ({ page }) => {
    await openPage(page, 'Getting Started')

    await inlineLink(page).click({ modifiers: ['ControlOrMeta'] })

    await expectStillOnGettingStartedWithBackgroundTab(page)
  })

  test('Ctrl+click on a link in the block being edited opens it behind the current page', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    await focusBlockById(page, LINK_BLOCK)

    await page
      .locator('[data-testid="block-editor"] [data-testid="block-link-chip"]')
      .click({ modifiers: ['ControlOrMeta'] })

    await expectStillOnGettingStartedWithBackgroundTab(page)
  })

  test('Ctrl+click on a link in page mode opens it behind the current page', async ({ page }) => {
    await openInPageMode(page)

    await page
      .locator(`${PAGE_MODE_EDITOR} [data-testid="block-link-chip"]`)
      .click({ modifiers: ['ControlOrMeta'] })

    await expectStillOnGettingStartedWithBackgroundTab(page)
  })

  test('Ctrl+click on a block ref opens its page behind, on the block once brought forward', async ({
    page,
  }) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    await page.keyboard.press('End')
    await page.keyboard.type(' ((complement', { delay: 30 })
    await expect(
      activeSuggestionList(page).locator('[data-testid="suggestion-item"]').first(),
    ).toBeVisible()
    await pickWithEnter(page)
    await saveBlock(page)

    await page
      .locator('[data-testid="block-static"] [data-testid="block-ref-chip"]')
      .click({ modifiers: ['ControlOrMeta'] })

    await expectStillOnGettingStartedWithBackgroundTab(page)
    await tabs(page).nth(1).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
    await expect(
      page.locator(
        `[data-testid="sortable-block"][data-block-id="${QUICK_NOTES_FIRST_BLOCK}"] [data-testid="block-editor"]`,
      ),
    ).toBeVisible()
  })

  test('Alt+Enter with the caret right after a link in a block follows it', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await focusBlockById(page, LINK_BLOCK)
    await page.keyboard.press('End')
    for (const _ of ' for tips.') await page.keyboard.press('ArrowLeft')
    // The editor has taken the caret's move once it draws the link's syntax beside it.
    await expect(page.getByTestId('md-reveal-chip-marker')).toHaveText(['[[', ']]'])

    await page.keyboard.press('Alt+Enter')

    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
    await expect(tabs(page)).toHaveCount(0)
  })

  test('Alt+Enter with the caret right before a link in page mode follows it', async ({ page }) => {
    await openInPageMode(page)
    await page.evaluate((selector) => {
      const { editor } = document.querySelector(selector) as HTMLElement & {
        editor: {
          state: {
            doc: {
              descendants: (f: (node: { type: { name: string } }, pos: number) => void) => void
            }
          }
          commands: { setTextSelection: (pos: number) => boolean }
          view: { focus: () => void }
        }
      }
      let chipPos = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'block_link' && chipPos < 0) chipPos = pos
      })
      editor.commands.setTextSelection(chipPos)
      editor.view.focus()
    }, PAGE_MODE_EDITOR)
    await expect(page.locator(PAGE_MODE_EDITOR)).toBeFocused()

    await page.keyboard.press('Alt+Enter')

    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
    await expect(tabs(page)).toHaveCount(0)
  })
})
