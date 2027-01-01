/**
 * Small edges and fills of shared controls that only a drawn page shows: what lies
 * over what, what stands under what, and which colour an outlined button takes.
 */
import type { Locator, Page } from '@playwright/test'

import {
  activeSuggestionList,
  expect,
  focusBlock,
  navigateToView,
  openPage,
  test,
  waitForBoot,
} from './helpers'
import { atRest } from './helpers/gestures'

/** The x at which `locator`'s first words start. */
function textLeft(locator: Locator): Promise<number> {
  return locator.evaluate((el) => {
    const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let node = words.nextNode()
    while (node && !node.textContent?.trim()) node = words.nextNode()
    if (!node) throw new Error('no text')
    const range = document.createRange()
    range.selectNodeContents(node)
    return range.getBoundingClientRect().left
  })
}

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test("a keycap in a tooltip stands over the tooltip's arrow @search", async ({ page }) => {
  await page.getByTestId('header-search-button').hover()
  const tooltip = page.locator('[data-slot="tooltip-content"]')
  await expect(tooltip.locator('kbd').first()).toBeVisible()
  // A tooltip takes no pointer; the order of what is painted is read by hit-testing.
  await page.addStyleTag({ content: '* { pointer-events: auto !important; }' })
  const top = await tooltip.evaluate((el) => {
    const arrow = el.querySelector('svg')?.getBoundingClientRect()
    const keycap = [...el.querySelectorAll('kbd')]
      .map((kbd) => kbd.getBoundingClientRect())
      .find((r) => arrow && r.left < arrow.right && r.right > arrow.left)
    if (!arrow || !keycap) return 'no keycap over the arrow'
    const x = (Math.max(arrow.left, keycap.left) + Math.min(arrow.right, keycap.right)) / 2
    return document.elementFromPoint(x, keycap.top + 1)?.tagName
  })
  expect(top).toBe('KBD')
})

test('the Create row of the link list lines up with the pages above it @editor', async ({
  page,
}) => {
  await openPage(page, 'Getting Started')
  await focusBlock(page)
  await page.keyboard.press('End')
  await page.keyboard.type(' [[Meeting')
  const rows = activeSuggestionList(page).getByRole('option')
  const create = rows.filter({ hasText: 'Create' })
  await expect(create).toBeVisible()
  const edges = (row: Locator) =>
    row.evaluate((el) => {
      const icon = el.querySelector('svg')?.getBoundingClientRect()
      return { left: icon?.left, width: icon?.width }
    })
  expect(await edges(create)).toEqual(await edges(rows.first()))
  expect(await textLeft(create)).toBeCloseTo(await textLeft(rows.first()), 0)
})

/** How far the words of the first highlight stand from the text before it and after it. */
function gapsAround(mark: Locator): Promise<number[]> {
  return mark.first().evaluate((el) => {
    const line = document.createTreeWalker(
      el.closest('[data-testid="block-static"], .ProseMirror') ?? el,
      NodeFilter.SHOW_TEXT,
    )
    const boxes: DOMRect[] = []
    while (line.nextNode()) {
      const range = document.createRange()
      range.selectNodeContents(line.currentNode)
      boxes.push(range.getBoundingClientRect())
    }
    const [before, words, after] = boxes
    if (!before || !words || !after) throw new Error('no text beside the highlight')
    return [el.getBoundingClientRect().left - before.right, after.left - words.right]
  })
}

test('a highlight touches the words on both sides, and its tint covers neither, read and edited @editor', async ({
  page,
}) => {
  await openPage(page, 'Getting Started')
  const editor = await focusBlock(page)
  await page.keyboard.press('Control+a')
  await page.keyboard.type('un==think==able')
  await expect(editor.locator('mark')).toHaveText('think')
  const edited = await gapsAround(editor.locator('mark'))
  await page.keyboard.press('Escape')
  const mark = page.getByTestId('block-static').first().locator('mark')
  await expect(mark).toHaveText('think')
  for (const [before, after] of [edited, await gapsAround(mark)]) {
    expect(before).toBeCloseTo(0, 0)
    expect(after).toBeCloseTo(0, 0)
  }
})

test("an outlined button among quiet words keeps the text's colour @pages", async ({ page }) => {
  await navigateToView(page, 'Trash')
  await expect(page.getByRole('button', { name: 'Edit history', exact: true })).toHaveCSS(
    'color',
    await page.locator('body').evaluate((el) => getComputedStyle(el).color),
  )
})

/** How light `button`'s fill is, 0 to 765, once it has stopped changing; 'none' without one. */
async function fillLightness(button: Locator): Promise<number | 'none'> {
  await atRest(button)
  return button.evaluate((el) => {
    const context = document.createElement('canvas').getContext('2d')
    if (!context) throw new Error('no canvas')
    context.fillStyle = getComputedStyle(el).backgroundColor
    context.fillRect(0, 0, 1, 1)
    const [r = 0, g = 0, b = 0, alpha] = context.getImageData(0, 0, 1, 1).data
    return alpha === 0 ? 'none' : r + g + b
  })
}

async function expectDarkerWhenPressed(page: Page, button: Locator): Promise<void> {
  expect(await fillLightness(button)).toBe('none')
  await button.hover()
  const hovered = await fillLightness(button)
  if (hovered === 'none') throw new Error('no fill under the pointer')
  await page.mouse.down()
  expect(await fillLightness(button)).toBeLessThan(hovered)
}

test("a ghost button and a dialog's × fill under the pointer, and darker while pressed @search", async ({
  page,
}) => {
  await navigateToView(page, 'Search')
  const help = page.getByTestId('search-help-button')
  await expectDarkerWhenPressed(page, help)
  await page.mouse.up()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expectDarkerWhenPressed(page, dialog.locator('button:has([data-slot="close-button-icon"])'))
})

test("the calendar's month arrows are as clear as its other icons @journal", async ({ page }) => {
  await navigateToView(page, 'Journal')
  await page.getByRole('button', { name: /Open calendar picker$/ }).click()
  const picker = page.getByRole('dialog', { name: 'Date picker' })
  for (const name of ['Go to the Previous Month', 'Go to the Next Month']) {
    await expect(picker.getByRole('button', { name })).toHaveCSS('opacity', '1')
  }
})
