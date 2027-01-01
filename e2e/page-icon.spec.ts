// @real-backend
import type { Locator, Page } from '@playwright/test'

import {
  activeDialog,
  activeSuggestionList,
  blurEditors,
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  pageTitle,
  reopenTitled,
  test,
  waitForBoot,
} from './helpers'

/**
 * A page's icon: one emoji, set from the page's ⋮ menu and shown wherever its name is, never as
 * part of the name.
 */

const TITLE = 'Quick Notes'

async function pageAction(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  await page.getByRole('menuitem', { name, exact: true }).click()
}

async function pickEmoji(page: Page, name: string): Promise<void> {
  const picker = activeDialog(page)
  await expect(picker).toHaveAccessibleName('Page icon')
  await picker.getByRole('searchbox', { name: 'Search emoji', exact: true }).fill(name)
  await picker.getByRole('gridcell', { name, exact: true }).click()
  await expect(picker).toHaveCount(0)
}

const icon = (scope: Locator) => scope.locator('[data-page-icon]')
const titleIcon = (page: Page) => page.getByRole('button', { name: 'Change icon', exact: true })
const bookmark = (page: Page) =>
  page.getByTestId('sidebar-bookmarks').getByRole('button', { name: TITLE, exact: true })
const tab = (page: Page) => page.getByRole('tab', { name: TITLE })
const pagesRow = (page: Page) =>
  page.locator('[data-page-item][data-starred="true"]', { hasText: TITLE })
const recentPage = (page: Page) =>
  page.getByRole('list', { name: 'Recent' }).getByRole('button', { name: TITLE, exact: true })

/** Leave the page and open it from its row in Pages; its name is on tabs and a bookmark too. */
async function reopen(page: Page): Promise<void> {
  await navigateToView(page, 'Pages')
  await pagesRow(page).getByText(TITLE, { exact: true }).click()
  await expect(pageTitle(page)).toHaveText(TITLE)
}

/** The page open, bookmarked and in a second tab, so that the tab bar shows. */
async function openInTwoTabs(page: Page): Promise<void> {
  await waitForBoot(page)
  await openPage(page, TITLE)
  await page.getByRole('button', { name: 'Bookmark this page', exact: true }).click()
  await pageAction(page, 'Open in new tab')
  await expect(tab(page).first()).toBeVisible()
}

test('an icon set from the page menu stands before the name everywhere @pages @search', async ({
  page,
}) => {
  await openInTwoTabs(page)
  const properties = await page.getByRole('button', { name: /^Properties \d+$/ }).allTextContents()

  await pageAction(page, 'Set icon…')
  await pickEmoji(page, 'rocket')

  await expect(titleIcon(page)).toHaveText('🚀')
  await expect(pageTitle(page)).toHaveText(TITLE)
  await expect(icon(bookmark(page))).toHaveText('🚀')
  await expect(icon(tab(page).first())).toHaveText('🚀')
  expect(await page.getByRole('button', { name: /^Properties \d+$/ }).allTextContents()).toEqual(
    properties,
  )

  // The icon is a button too: it changes what it shows.
  await titleIcon(page).click()
  await pickEmoji(page, 'seedling')
  await expect(titleIcon(page)).toHaveText('🌱')

  // Zoomed into a block, the way back to the page has its icon.
  await page.getByTestId('block-static').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Zoom in' }).click()
  await expect(icon(page.getByRole('button', { name: 'Exit zoom', exact: true }))).toHaveText('🌱')

  await reopen(page)
  await expect(titleIcon(page)).toHaveText('🌱')
  await expect(icon(bookmark(page))).toHaveText('🌱')
  await expect(icon(tab(page).first())).toHaveText('🌱')
  await navigateToView(page, 'Pages')
  await expect(icon(pagesRow(page))).toHaveText('🌱')
  await navigateToView(page, 'Search')
  await expect(icon(recentPage(page))).toHaveText('🌱')
  await page.getByPlaceholder('Search blocks...').fill(TITLE)
  await expect(icon(page.getByRole('option', { name: TITLE }))).toHaveText('🌱')
})

test('an icon removed from the page menu is gone everywhere @pages', async ({ page }) => {
  await openInTwoTabs(page)
  await pageAction(page, 'Set icon…')
  await pickEmoji(page, 'rocket')
  for (const scope of [bookmark(page), tab(page).first()])
    await expect(icon(scope)).toHaveText('🚀')

  await reopen(page)
  await pageAction(page, 'Remove icon')
  await expect(titleIcon(page)).toHaveCount(0)
  await expect(page.locator('[data-page-icon]')).toHaveCount(0)
  await reopen(page)
  await expect(pageTitle(page)).toHaveText(TITLE)
  await expect(page.locator('[data-page-icon]')).toHaveCount(0)
  await navigateToView(page, 'Pages')
  await expect(pagesRow(page)).toBeVisible()
  await expect(page.locator('[data-page-icon]')).toHaveCount(0)
})

/** The text `Ctrl+C` puts on the clipboard. */
async function copied(page: Page): Promise<string> {
  const text = await page.evaluateHandle(() => {
    const seen = { text: null as string | null }
    window.addEventListener(
      'copy',
      (e) => {
        seen.text = e.clipboardData?.getData('text/plain') || String(getSelection())
      },
      { once: true },
    )
    return seen
  })
  await page.keyboard.press('ControlOrMeta+c')
  await expect.poll(() => text.evaluate((seen) => seen.text)).not.toBeNull()
  return (await text.evaluate((seen) => seen.text)) ?? ''
}

test('a link shows its page’s icon, and its text, its width and its Markdown stay the same @pages @editor @search', async ({
  page,
}) => {
  const linking = page.getByTestId('sortable-block').filter({ hasText: 'Use the sidebar to' })
  const link = linking.getByText(TITLE, { exact: true })
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  const blockId = (await linking.getAttribute('data-block-id')) as string
  const stored = () =>
    ipc<{ content: string }>(page, 'get_block', { blockId }).then(({ content }) => content)
  const before = await stored()
  const plainWidth = (await link.boundingBox())?.width ?? 0
  await expect(link).not.toHaveAttribute('data-icon')

  await link.click()
  await expect(pageTitle(page)).toHaveText(TITLE)
  await pageAction(page, 'Set icon…')
  await pickEmoji(page, 'rocket')
  await reopenTitled(page, 'Getting Started')

  await expect(link).toHaveAttribute('data-icon', '🚀')
  const staticBox = await link.boundingBox()
  expect(staticBox?.width).toBeGreaterThan(plainWidth + 8)
  // Every width: the icon stays on the line of the name's first letter.
  const strandedAt = await link.evaluate((el) => {
    const block = el.closest('[data-testid="block-static"]') as HTMLElement
    const letter = document.createRange()
    letter.setStart(el.firstChild as Text, 0)
    letter.setEnd(el.firstChild as Text, 1)
    const stranded: number[] = []
    for (let width = 600; width >= 100; width -= 1) {
      block.style.width = `${width}px`
      const firstLine = el.getClientRects()[0] as DOMRect
      if (letter.getBoundingClientRect().top >= firstLine.bottom - 2) stranded.push(width)
    }
    block.style.width = ''
    return stranded
  })
  expect(strandedAt).toEqual([])

  await linking.getByTestId('block-static').selectText()
  expect(await copied(page)).toContain(`See ${TITLE} for tips.`)

  const editor = await focusBlockById(page, blockId)
  const edited = editor.locator('.block-link-chip')
  await expect(edited).toHaveAttribute('data-icon', '🚀')
  await expect(edited).toHaveText(TITLE)
  expect((await edited.boundingBox())?.width).toBeCloseTo(staticBox?.width ?? 0, 1)
  await editor.press('ControlOrMeta+a')
  const fromEditor = await copied(page)
  expect(fromEditor).toContain('Use the sidebar to')
  expect(fromEditor).not.toContain('🚀')

  // The list `[[` opens has the icon too.
  await editor.press('End')
  await page.keyboard.type(' [[Quick')
  const option = activeSuggestionList(page).getByRole('option', { name: TITLE, exact: true })
  await expect(icon(option)).toHaveText('🚀')
  await page.keyboard.press('Escape')
  for (let i = 0; i < ' [[Quick'.length; i += 1) await page.keyboard.press('Backspace')
  await blurEditors(page)
  await expect.poll(stored).toBe(before)

  await page.keyboard.press('ControlOrMeta+f')
  const find = page.getByTestId('in-page-find-input')
  await find.fill(TITLE)
  await expect(page.getByTestId('in-page-find-counter')).toHaveText('1 of 1')
  await find.fill('🚀')
  await expect(page.getByTestId('in-page-find-counter')).toHaveText('0 of 0')
})
