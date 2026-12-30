/**
 * An empty page's look in both editing modes against the mock backend: a new
 * page and an empty journal day ask *Start writing, or type / for commands* in
 * Blocks and Page mode, at rest and while edited; page mode draws its frame and
 * footer only while the page is edited, or the focus is in the footer, and
 * drawing them moves nothing; and the edited box keeps clear of the formatting
 * toolbar's rule.
 */

import type { Locator, Page } from '@playwright/test'

import {
  axeViolations,
  blurEditors,
  createPageFromPagesView,
  expect,
  navigateToView,
  test,
  waitForBoot,
} from './helpers'

const ASK = 'Start writing, or type / for commands'
const ROVING = '[data-testid="block-editor"] [contenteditable="true"]'
const FRAME = '.page-mode-frame'
const TRANSPARENT = 'rgba(0, 0, 0, 0)'

/** Each empty surface, opened in block mode with its one block edited; `scope` is its root. */
const SURFACES = [
  {
    name: 'a new page',
    scope: '.page-editor',
    open: async (page: Page) => {
      await navigateToView(page, 'Pages')
      await createPageFromPagesView(page, 'Empty look')
    },
  },
  {
    name: 'an empty journal day',
    scope: '.journal-day-page',
    open: async (page: Page) => {
      // The seed has no page for tomorrow.
      await page.getByRole('button', { name: 'Next day' }).first().click()
      await page.getByRole('button', { name: 'Add your first block' }).click()
      await expect(page.locator(ROVING)).toBeFocused()
    },
  },
]

/** The theme's `--border`, as the browser resolves it. */
function borderColor(page: Page): Promise<string> {
  return page.evaluate(() => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--border)'
    document.body.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  })
}

/** How far below the formatting toolbar's rule `box` starts, in whole pixels. */
async function gapUnderToolbar(page: Page, box: Locator): Promise<number> {
  const bar = await page.locator('[data-view-toolbar] > div').boundingBox()
  const top = await box.boundingBox()
  if (bar === null || top === null) throw new Error('toolbar or box not laid out')
  return Math.round(top.y - (bar.y + bar.height))
}

/** The placeholder text `line` paints, read off its `::before`. */
function painted(line: Locator): Promise<string> {
  return line.evaluate((el) => getComputedStyle(el, '::before').content)
}

test.describe('an empty page looks the same in both editing modes @editor @pages @journal', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  for (const surface of SURFACES) {
    test(`${surface.name} asks the same at rest and edited, and page mode frames it only while edited`, async ({
      page,
    }) => {
      await surface.open(page)
      const scope = page.locator(surface.scope)

      // Block mode, edited: the editor's placeholder, its box clear of the toolbar's rule.
      const edited = scope.locator('[data-testid="block-editor"] p.is-editor-empty')
      await expect(edited).toHaveAttribute('data-placeholder', ASK)
      expect(await gapUnderToolbar(page, scope.locator('[data-testid="block-frame"]'))).toBe(8)

      // Block mode, at rest: the same words, upright.
      await blurEditors(page)
      const resting = scope.locator('.block-placeholder')
      await expect(resting).toHaveText(ASK)
      await expect(resting).toHaveCSS('font-style', 'normal')

      // Page mode, at rest: the same words, no frame and no footer.
      await page
        .getByRole('radiogroup', { name: 'Editing mode' })
        .getByRole('radio', { name: 'Page' })
        .click()
      const frame = scope.locator(FRAME)
      const line = frame.locator('p.is-editor-empty')
      await expect(line).toHaveAttribute('data-placeholder', ASK)
      // An empty page takes the caret a frame after it shows.
      await expect(frame.getByRole('textbox')).toBeFocused()
      await blurEditors(page)
      expect(await painted(line)).toBe(`"${ASK}"`)
      await expect(frame).toHaveCSS('border-top-color', TRANSPARENT)
      const hint = frame.getByRole('button', { name: 'Supports Markdown' })
      await expect(hint).toBeHidden()
      const atRest = await line.boundingBox()
      expect(await axeViolations(page, surface.scope)).toEqual([])

      // Page mode, edited: the frame and footer show, and the text stays where it was.
      await line.click()
      const border = await borderColor(page)
      await expect(frame).toHaveCSS('border-top-color', border)
      await expect(hint).toBeVisible()
      expect(await painted(line)).toBe(`"${ASK}"`)
      expect(await line.boundingBox()).toEqual(atRest)
      expect(await gapUnderToolbar(page, frame)).toBe(8)

      // The focus in the footer keeps them.
      await hint.focus()
      await expect(frame).toHaveCSS('border-top-color', border)
      await expect(hint).toBeVisible()
    })
  }
})
